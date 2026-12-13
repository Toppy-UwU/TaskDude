# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Podch and TaskDude contributors
"""TaskDude - self-hosted task manager: Sites -> Projects -> Tasks -> Subtasks (+ notes everywhere).

Customizable: statuses, board columns, dashboard tiles, checklist templates and defaults live in the DB
and are edited from the Settings page.
"""
import asyncio
import hmac
import json
import logging
import os
import re
import secrets
import time
from calendar import monthrange
from contextlib import asynccontextmanager
from datetime import date, timedelta
from pathlib import Path
from typing import Literal, Optional

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import __version__, db

log = logging.getLogger("taskdude")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

STATIC = Path(__file__).parent / "static"

# ---------------------------------------------------------------- auth config
PASSWORD = os.environ.get("TASKDUDE_PASSWORD", "")
AUTH_DISABLED = os.environ.get("TASKDUDE_AUTH_DISABLED") == "1"
COOKIE_SECURE = os.environ.get("TASKDUDE_COOKIE_SECURE", "0") == "1"
SESSION_TTL = int(os.environ.get("TASKDUDE_SESSION_HOURS", "12")) * 3600
if not PASSWORD and not AUTH_DISABLED:
    PASSWORD = secrets.token_urlsafe(18)
    log.warning("TASKDUDE_PASSWORD not set. Generated one-time password: %s", PASSWORD)

SESSIONS: dict[str, float] = {}          # token -> expiry (in-memory; restart = re-login)
FAILS: dict[str, list[float]] = {}       # ip -> failure timestamps


@asynccontextmanager
async def lifespan(_app):
    db.init_db()
    with db.tx() as conn:
        n = cleanup_files(conn)
        if n:
            log.info("removed %d unreferenced upload(s)", n)
    if os.environ.get("TASKDUDE_SEED_DEMO") == "1":
        from .seed import seed_if_empty
        seed_if_empty()
    run_repeats_now()
    ticker = asyncio.create_task(_repeat_ticker())
    yield
    ticker.cancel()


async def _repeat_ticker():
    """Create due repeating tasks every hour, so they appear even if nobody opens the app."""
    while True:
        await asyncio.sleep(3600)
        try:
            await asyncio.to_thread(run_repeats_now)
        except Exception:  # keep ticking; the next page load / hour retries
            log.exception("repeating tasks: run failed")


app = FastAPI(title="TaskDude", version=__version__, docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    # CSRF guard: state-changing API calls need a custom header (forces CORS preflight)
    if request.url.path.startswith("/api/") and request.method not in ("GET", "HEAD", "OPTIONS"):
        if request.headers.get("x-taskdude") != "1":
            return JSONResponse({"detail": "missing X-TaskDude header"}, status_code=403)
    resp = await call_next(request)
    resp.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    )
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "no-referrer"
    if request.url.path.startswith("/api/files/"):
        resp.headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
    else:
        resp.headers["Cache-Control"] = "no-store" if request.url.path.startswith("/api/") else "no-cache"
    return resp


def require_auth(request: Request):
    if AUTH_DISABLED:
        return
    tok = request.cookies.get("td_session", "")
    exp = SESSIONS.get(tok)
    if not exp or exp < time.time():
        SESSIONS.pop(tok, None)
        raise HTTPException(401, "login required")


class Login(BaseModel):
    password: str = Field(max_length=256)


@app.post("/api/login")
def login(body: Login, request: Request, response: Response):
    ip = request.client.host if request.client else "?"
    now = time.time()
    recent = [t for t in FAILS.get(ip, []) if now - t < 300]
    if len(recent) >= 5:
        raise HTTPException(429, "too many attempts, wait 5 minutes")
    if AUTH_DISABLED or hmac.compare_digest(body.password.encode(), PASSWORD.encode()):
        FAILS.pop(ip, None)
        tok = secrets.token_urlsafe(32)
        SESSIONS[tok] = now + SESSION_TTL
        response.set_cookie("td_session", tok, httponly=True, samesite="strict",
                            secure=COOKIE_SECURE, max_age=SESSION_TTL, path="/")
        return {"ok": True}
    recent.append(now)
    FAILS[ip] = recent
    log.warning("failed login from %s", ip)
    raise HTTPException(401, "wrong password")


@app.post("/api/logout")
def logout(request: Request, response: Response):
    SESSIONS.pop(request.cookies.get("td_session", ""), None)
    response.delete_cookie("td_session", path="/")
    return {"ok": True}


@app.get("/api/me")
def me(_=Depends(require_auth)):
    return {"ok": True, "auth": not AUTH_DISABLED}


# ---------------------------------------------------------------- status helpers
# Statuses are rows in the `statuses` table. These subqueries keep every query in sync with Settings.
OPEN_SQL = "(SELECT key FROM statuses WHERE grp != 'closed')"
CLOSED_SQL = "(SELECT key FROM statuses WHERE grp = 'closed')"
ME_SQL = "(SELECT key FROM statuses WHERE grp = 'me')"
OTHER_SQL = "(SELECT key FROM statuses WHERE grp = 'other')"
STATUS_ORDER = "COALESCE((SELECT position FROM statuses st WHERE st.key = t.status), 999)"
PRIO_ORDER = "CASE t.priority WHEN 'crit' THEN 0 WHEN 'high' THEN 1 WHEN 'med' THEN 2 ELSE 3 END"
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

DEFAULT_SETTINGS = {"default_project_view": "board", "due_soon_days": 7, "dashboard_mode": "simple", "board_layout": "grid",
                    "dash_collapsed": [], "theme": "system", "accent": "teal",  # dash_collapsed: site ids minimized on the dashboard
                    # Calendar page + week summary (all editable in Settings / on the calendar page)
                    "week_start": "mon",                          # mon | sun
                    "week_statuses": ["new", "todo", "pending"],  # statuses counted as "work for the week"
                    "week_overdue": True,                         # also count every open task past its due date
                    "week_scope": "any",                          # any | week | week_or_none (which due dates count)
                    "calendar_show_closed": False,
                    "ui_hidden": []}  # parts of pages switched off with "Show / hide": "<page>.<part>"
STATUS_KEY_RE = re.compile(r"^[a-z0-9_]{1,30}$")
UI_KEY_RE = re.compile(r"^[a-z_]{1,30}\.[a-z_]{1,30}$")


def statuses(conn) -> list[dict]:
    return db.rows(conn.execute("SELECT * FROM statuses ORDER BY position, key"))


def status_group(conn, key: str) -> str:
    r = conn.execute("SELECT grp FROM statuses WHERE key = ?", (key,)).fetchone()
    if not r:
        raise HTTPException(422, f"unknown status: {key}")
    return r[0]


def default_status(conn) -> str:
    r = conn.execute("SELECT key FROM statuses ORDER BY grp != 'me', position LIMIT 1").fetchone()
    return r[0] if r else "new"


def get_settings(conn) -> dict:
    out = dict(DEFAULT_SETTINGS)
    for k, v in conn.execute("SELECT key, value FROM settings WHERE key IN (%s)" %
                             ",".join("?" * len(DEFAULT_SETTINGS)), list(DEFAULT_SETTINGS)):
        out[k] = json.loads(v)
    return out


def templates_list(conn) -> list[dict]:
    rows = db.rows(conn.execute("SELECT * FROM templates ORDER BY position, id"))
    for r in rows:
        r["subtasks"] = json.loads(r["subtasks"])
    return rows


# ---------------------------------------------------------------- models
Priority = Literal["low", "med", "high", "crit"]
ProjStatus = Literal["active", "on_hold", "done"]
S = lambda n=200: Field(default=None, max_length=n)  # noqa: E731


class SiteIn(BaseModel):
    name: Optional[str] = S(120)
    contact: Optional[str] = S(500)
    access: Optional[str] = S(500)
    maint_window: Optional[str] = S(200)
    cred_ref: Optional[str] = S(200)
    archived: Optional[bool] = None


class ProjectIn(BaseModel):
    site_id: Optional[int] = None
    name: Optional[str] = S(200)
    project_no: Optional[str] = S(60)
    status: Optional[ProjStatus] = None
    start_date: Optional[str] = S(10)
    due_date: Optional[str] = S(10)


class TaskIn(BaseModel):
    project_id: Optional[int] = None
    title: Optional[str] = S(300)
    status: Optional[str] = S(30)
    priority: Optional[Priority] = None
    due_date: Optional[str] = S(10)
    tags: Optional[str] = S(300)
    position: Optional[int] = None
    template_id: Optional[int] = None


class ReorderIn(BaseModel):
    project_id: int
    status: str = Field(max_length=30)
    ids: list[int] = Field(max_length=2000)


class SubtaskIn(BaseModel):
    task_id: Optional[int] = None
    title: Optional[str] = S(300)
    done: Optional[bool] = None
    position: Optional[int] = None


class NoteIn(BaseModel):
    site_id: Optional[int] = None
    project_id: Optional[int] = None
    task_id: Optional[int] = None
    subtask_id: Optional[int] = None
    body: Optional[str] = Field(default=None, max_length=50_000)


class StatusIn(BaseModel):
    label: Optional[str] = S(40)
    color: Optional[str] = S(7)
    grp: Optional[Literal["me", "other", "closed"]] = None
    on_board: Optional[bool] = None
    on_dashboard: Optional[bool] = None


class OrderIn(BaseModel):
    keys: list[str] = Field(max_length=100)


class IdOrderIn(BaseModel):
    ids: list[int] = Field(max_length=1000)


class TemplateIn(BaseModel):
    name: Optional[str] = S(100)
    subtasks: Optional[list[str]] = Field(default=None, max_length=200)


class SettingsIn(BaseModel):
    default_project_view: Optional[Literal["board", "list"]] = None
    due_soon_days: Optional[int] = Field(default=None, ge=1, le=90)
    dashboard_mode: Optional[Literal["simple", "detailed"]] = None
    board_layout: Optional[Literal["grid", "row"]] = None
    dash_collapsed: Optional[list[int]] = Field(default=None, max_length=1000)
    theme: Optional[Literal["system", "light", "dark", "notebook"]] = None
    accent: Optional[Literal["teal", "blue", "purple", "pink", "orange", "green"]] = None
    week_start: Optional[Literal["mon", "sun"]] = None
    week_statuses: Optional[list[str]] = Field(default=None, max_length=30)
    week_overdue: Optional[bool] = None
    week_scope: Optional[Literal["any", "week", "week_or_none"]] = None
    calendar_show_closed: Optional[bool] = None
    ui_hidden: Optional[list[str]] = Field(default=None, max_length=200)


def _check_date(v):
    if v in (None, ""):
        return None
    try:
        date.fromisoformat(v)
    except ValueError:
        raise HTTPException(422, f"bad date: {v}")
    return v


def _insert(conn, table, data: dict) -> int:
    cols = ", ".join(data)
    q = ", ".join("?" for _ in data)
    return conn.execute(f"INSERT INTO {table} ({cols}) VALUES ({q})", list(data.values())).lastrowid


def _update(conn, table, id_, data: dict, idcol="id"):
    if not data:
        return
    sets = ", ".join(f"{k} = ?" for k in data)
    cur = conn.execute(f"UPDATE {table} SET {sets} WHERE {idcol} = ?", [*data.values(), id_])
    if cur.rowcount == 0:
        raise HTTPException(404, f"{table[:-1]} not found")


def _delete(table, id_):
    with db.tx() as conn:
        if conn.execute(f"DELETE FROM {table} WHERE id = ?", (id_,)).rowcount == 0:
            raise HTTPException(404, "not found")
        if table in ("sites", "projects", "tasks", "subtasks", "notes"):
            cleanup_files(conn)
    return {"ok": True}


def _notes(conn, col, id_):
    return db.rows(conn.execute(f"SELECT * FROM notes WHERE {col} = ? ORDER BY created_at DESC, id DESC", (id_,)))


def _now():
    return time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime())


TASK_LIST_SQL = """
SELECT t.*, p.name AS project_name, p.project_no, p.site_id, s.name AS site_name,
  (SELECT COUNT(*) FROM subtasks x WHERE x.task_id = t.id) AS sub_total,
  (SELECT COUNT(*) FROM subtasks x WHERE x.task_id = t.id AND x.done = 1) AS sub_done,
  (SELECT COUNT(*) FROM notes n WHERE n.task_id = t.id) AS note_count
FROM tasks t JOIN projects p ON p.id = t.project_id JOIN sites s ON s.id = p.site_id
"""


# ---------------------------------------------------------------- tree (sidebar + meta)
@app.get("/api/tree", dependencies=[Depends(require_auth)])
def tree():
    run_repeats_now()
    with db.tx() as conn:
        cfg = get_settings(conn)
        sites = db.rows(conn.execute("SELECT * FROM sites WHERE archived = 0 ORDER BY position, name COLLATE NOCASE"))
        projs = db.rows(conn.execute(f"""
            SELECT p.*,
              (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_total,
              (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status IN {CLOSED_SQL}) AS task_done,
              (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status IN {OTHER_SQL}) AS task_stuck
            FROM projects p ORDER BY p.status = 'done', p.name COLLATE NOCASE"""))
        today = date.today().isoformat()
        soon = (date.today() + timedelta(days=cfg["due_soon_days"])).isoformat()
        counts = dict(conn.execute(f"""
            SELECT 'today', COUNT(*) FROM tasks WHERE status IN {OPEN_SQL} AND (status = 'in_progress' OR due_date <= ?)
            UNION ALL SELECT 'week', COUNT(*) FROM tasks WHERE status IN {OPEN_SQL} AND due_date <= ?
            UNION ALL SELECT 'attention', COUNT(*) FROM tasks WHERE status IN {OTHER_SQL}
            UNION ALL SELECT 'overdue', COUNT(*) FROM tasks WHERE status IN {OPEN_SQL} AND due_date < ?
        """, (today, soon, today)).fetchall())
        sts = statuses(conn)
        tpls = [{"id": t["id"], "name": t["name"], "count": len(t["subtasks"])} for t in templates_list(conn)]
        rules = db.rows(conn.execute("SELECT id, title, every, unit, first_due, next_due, lead_days, active FROM recurring ORDER BY next_due, id"))
    by_site: dict[int, list] = {}
    for p in projs:
        by_site.setdefault(p["site_id"], []).append(p)
    for s in sites:
        s["projects"] = by_site.get(s["id"], [])
    return {"sites": sites, "counts": counts, "statuses": sts, "templates": tpls, "settings": cfg, "recurring": rules,
            "version": __version__}


# ---------------------------------------------------------------- dashboard
@app.get("/api/dashboard", dependencies=[Depends(require_auth)])
def dashboard(site_id: Optional[int] = None):
    """Site -> project -> count of tasks in EVERY status, plus open / overdue / due soon. ?site_id= limits to one site."""
    today = date.today().isoformat()
    with db.tx() as conn:
        cfg = get_settings(conn)
        soon = (date.today() + timedelta(days=cfg["due_soon_days"])).isoformat()
        sts_rows = statuses(conn)
        keys = [s["key"] for s in sts_rows]
        grp_of = {s["key"]: s["grp"] for s in sts_rows}
        sites = db.rows(conn.execute(
            "SELECT id, name, position FROM sites WHERE archived = 0 AND (? IS NULL OR id = ?) ORDER BY position, name COLLATE NOCASE",
            (site_id, site_id)))
        projs = db.rows(conn.execute(f"""
            SELECT p.id, p.site_id, p.name, p.project_no, p.status, p.due_date,
              SUM(t.status IN {OPEN_SQL})                          AS open,
              SUM(t.status IN {OPEN_SQL} AND t.due_date < :today)  AS overdue,
              SUM(t.status IN {OPEN_SQL} AND t.due_date <= :soon)  AS due_soon,
              COUNT(t.id)                                          AS total
            FROM projects p LEFT JOIN tasks t ON t.project_id = p.id
            WHERE p.status != 'done'
            GROUP BY p.id ORDER BY p.name COLLATE NOCASE""", {"today": today, "soon": soon}))
        per = conn.execute("SELECT project_id, status, COUNT(*) FROM tasks GROUP BY project_id, status").fetchall()
        nxt = {r["project_id"]: r for r in db.rows(conn.execute(f"""
            SELECT project_id, id, title, due_date, status FROM (
              SELECT t.*, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY
                t.due_date IS NULL, t.due_date, t.status != 'in_progress', t.position, t.id) AS rn
              FROM tasks t WHERE t.status IN {ME_SQL}) WHERE rn = 1"""))}
    counts: dict[int, dict] = {}
    for pid, st, n in per:
        counts.setdefault(pid, {})[st] = n
    extra = ("open", "overdue", "due_soon", "total", "me", "other", "closed")
    empty = lambda: {"by_status": dict.fromkeys(keys, 0), **dict.fromkeys(extra, 0)}  # noqa: E731

    def add(into, src):
        for k in keys:
            into["by_status"][k] += src["by_status"][k]
        for k in extra:
            into[k] += src[k]

    by_site: dict[int, list] = {}
    for p in projs:
        for k in extra:
            p[k] = p.get(k) or 0
        p["by_status"] = {k: counts.get(p["id"], {}).get(k, 0) for k in keys}
        for g in ("me", "other", "closed"):  # the 2-group (simple) dashboard uses these
            p[g] = sum(n for k, n in p["by_status"].items() if grp_of[k] == g)
        p["next"] = nxt.get(p["id"])
        by_site.setdefault(p["site_id"], []).append(p)
    totals = empty()
    for s in sites:
        s.update(empty())
        s["projects"] = by_site.get(s["id"], [])
        for p in s["projects"]:
            add(s, p)
        add(totals, s)
    return {"sites": sites, "totals": totals, "today": today, "due_soon_days": cfg["due_soon_days"],
            "mode": cfg["dashboard_mode"]}


@app.get("/api/views/{name}", dependencies=[Depends(require_auth)])
def view(name: Literal["today", "week", "attention", "overdue"]):
    today = date.today().isoformat()
    with db.tx() as conn:
        soon = (date.today() + timedelta(days=get_settings(conn)["due_soon_days"])).isoformat()
        where, args = {
            "today": (f"t.status IN {OPEN_SQL} AND (t.status = 'in_progress' OR t.due_date <= ?)", [today]),
            "week": (f"t.status IN {OPEN_SQL} AND t.due_date <= ?", [soon]),
            "attention": (f"t.status IN {OTHER_SQL}", []),
            "overdue": (f"t.status IN {OPEN_SQL} AND t.due_date < ?", [today]),
        }[name]
        tasks = db.rows(conn.execute(
            f"{TASK_LIST_SQL} WHERE {where} ORDER BY t.due_date IS NULL, t.due_date, {PRIO_ORDER}", args))
    return {"tasks": tasks, "today": today}


# ---------------------------------------------------------------- calendar + week summary
def _iso(v: Optional[str], name: str) -> Optional[date]:
    if v in (None, ""):
        return None
    try:
        return date.fromisoformat(v)
    except ValueError:
        raise HTTPException(422, f"bad {name}: {v}")


def week_of(day: date, week_start: str) -> date:
    """First day of the week that contains `day` (Monday or Sunday, from settings)."""
    shift = day.weekday() if week_start == "mon" else (day.weekday() + 1) % 7
    return day - timedelta(days=shift)


def _site_ids(raw: Optional[str]) -> Optional[list[int]]:
    """site_ids=1,3 -> only those sites; site_ids= (empty) -> no sites; absent -> None (all sites)."""
    if raw is None:
        return None
    parts = [x for x in raw.split(",") if x.strip()]
    if len(parts) > 200 or not all(x.strip().isdigit() for x in parts):
        raise HTTPException(422, f"bad site_ids: {raw[:50]}")
    return sorted({int(x) for x in parts})


def _site_filter(ids: Optional[list[int]]) -> str:
    """SQL fragment for TASK_LIST_SQL (alias s); ids are ints already, so inlining them is safe."""
    if ids is None:
        return ""
    return f"AND s.id IN ({','.join(map(str, ids))})" if ids else "AND 0"


@app.get("/api/calendar", dependencies=[Depends(require_auth)])
def calendar(start: str, end: str, site_ids: Optional[str] = None):
    """Tasks with a due date in [start, end] (max 62 days). Closed tasks only if calendar_show_closed is on.
    site_ids limits it to those sites (see _site_ids)."""
    d0, d1 = _iso(start, "start"), _iso(end, "end")
    if not d0 or not d1 or d1 < d0 or (d1 - d0).days > 62:
        raise HTTPException(422, "range must be 0-62 days")
    ids = _site_ids(site_ids)
    only_sites = _site_filter(ids)
    with db.tx() as conn:
        show_closed = get_settings(conn)["calendar_show_closed"]
        ghosts = planned(conn, d0.isoformat(), d1.isoformat(), ids)
        only_open = "" if show_closed else f"AND t.status IN {OPEN_SQL}"
        tasks = db.rows(conn.execute(
            f"""{TASK_LIST_SQL} WHERE t.due_date BETWEEN ? AND ? AND s.archived = 0 {only_open} {only_sites}
                ORDER BY t.due_date, {PRIO_ORDER}, {STATUS_ORDER}, t.id""", (d0.isoformat(), d1.isoformat())))
    return {"tasks": tasks, "today": date.today().isoformat(), "show_closed": show_closed, "planned": ghosts}


@app.get("/api/week-summary", dependencies=[Depends(require_auth)])
def week_summary(start: Optional[str] = None, site_ids: Optional[str] = None):
    """Workload for one week, for reporting to a manager. What counts is customizable (Settings):
    tasks in `week_statuses` (filtered by `week_scope`), plus, if `week_overdue`, every open task past its due date.
    Projects marked done and archived sites are left out, like on the dashboard. site_ids limits it to those sites."""
    today = date.today()
    ids = _site_ids(site_ids)
    with db.tx() as conn:
        cfg = get_settings(conn)
        sts = statuses(conn)
        known = {s["key"] for s in sts}
        sel = [k for k in cfg["week_statuses"] if k in known]
        d0 = week_of(_iso(start, "start") or today, cfg["week_start"])
        d1 = d0 + timedelta(days=6)
        w0, w1, t0 = d0.isoformat(), d1.isoformat(), today.isoformat()
        scope = {"any": "1",
                 "week": "t.due_date BETWEEN :w0 AND :w1",
                 "week_or_none": "(t.due_date IS NULL OR t.due_date BETWEEN :w0 AND :w1)"}[cfg["week_scope"]]
        args: dict = {"w0": w0, "w1": w1, "today": t0}
        conds = []
        if sel:
            args.update({f"s{i}": k for i, k in enumerate(sel)})
            conds.append(f"(t.status IN ({', '.join(f':s{i}' for i in range(len(sel)))}) AND {scope})")
        if cfg["week_overdue"]:
            conds.append(f"(t.status IN {OPEN_SQL} AND t.due_date < :today)")
        tasks = []
        if conds:
            tasks = db.rows(conn.execute(f"""
                {TASK_LIST_SQL} WHERE ({' OR '.join(conds)}) AND s.archived = 0 AND p.status != 'done' {_site_filter(ids)}
                ORDER BY s.position, s.name COLLATE NOCASE, p.name COLLATE NOCASE,
                         t.due_date IS NULL, t.due_date, {PRIO_ORDER}, t.id""", args))
        focus = None  # the included sites, when the summary is limited to some
        if ids is not None:
            focus = db.rows(conn.execute(
                f"SELECT id, name FROM sites s WHERE archived = 0 {_site_filter(ids)} ORDER BY position, name COLLATE NOCASE"))
    grp = {s["key"]: s["grp"] for s in sts}
    totals = {"total": len(tasks), "overdue": 0, "due_in_week": 0, "no_due": 0,
              "by_status": {s["key"]: 0 for s in sts}}
    sites: dict[int, dict] = {}
    for t in tasks:
        due = t["due_date"]
        t["overdue"] = bool(due and due < t0 and grp.get(t["status"]) != "closed")
        t["in_week"] = bool(due and w0 <= due <= w1)
        t["reason"] = "status" if t["status"] in sel else "overdue"
        totals["overdue"] += t["overdue"]
        totals["due_in_week"] += t["in_week"]
        totals["no_due"] += not due
        totals["by_status"][t["status"]] = totals["by_status"].get(t["status"], 0) + 1
        site = sites.setdefault(t["site_id"], {"id": t["site_id"], "name": t["site_name"], "count": 0, "overdue": 0, "projects": {}})
        proj = site["projects"].setdefault(t["project_id"], {"id": t["project_id"], "name": t["project_name"],
                                                             "project_no": t["project_no"], "count": 0, "overdue": 0})
        for o in (site, proj):
            o["count"] += 1
            o["overdue"] += t["overdue"]
    by_site = [{**s, "projects": list(s["projects"].values())} for s in sites.values()]
    return {"start": w0, "end": w1, "today": t0, "statuses": sel, "overdue_rule": cfg["week_overdue"],
            "scope": cfg["week_scope"], "week_start": cfg["week_start"], "totals": totals, "by_site": by_site,
            "tasks": tasks, "sites": focus}


@app.get("/api/search", dependencies=[Depends(require_auth)])
def search(q: str = ""):
    q = q.strip()
    if len(q) < 2:
        return {"tasks": [], "notes": []}
    like = f"%{q}%"
    with db.tx() as conn:
        tasks = db.rows(conn.execute(
            f"""{TASK_LIST_SQL} WHERE t.title LIKE ? OR t.tags LIKE ? OR p.project_no LIKE ?
                OR t.id IN (SELECT task_id FROM subtasks WHERE title LIKE ?)
                ORDER BY t.updated_at DESC LIMIT 50""", (like, like, like, like)))
        notes = db.rows(conn.execute("""
            SELECT n.*, COALESCE(n.task_id, (SELECT task_id FROM subtasks WHERE id = n.subtask_id)) AS any_task_id
            FROM notes n WHERE n.body LIKE ? ORDER BY n.created_at DESC LIMIT 50""", (like,)))
    return {"tasks": tasks, "notes": notes}


# ---------------------------------------------------------------- sites
@app.post("/api/sites", dependencies=[Depends(require_auth)])
def create_site(body: SiteIn):
    data = body.model_dump(exclude_unset=True, exclude_none=True)
    if not data.get("name", "").strip():
        raise HTTPException(422, "name required")
    with db.tx() as conn:
        data["position"] = conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM sites").fetchone()[0]
        return {"id": _insert(conn, "sites", data)}


@app.post("/api/sites/order", dependencies=[Depends(require_auth)])
def order_sites(body: IdOrderIn):
    with db.tx() as conn:
        existing = {r[0] for r in conn.execute("SELECT id FROM sites")}
        if set(body.ids) != existing or len(body.ids) != len(existing):
            raise HTTPException(422, "ids must list every site exactly once")
        conn.executemany("UPDATE sites SET position = ? WHERE id = ?", [(i, sid) for i, sid in enumerate(body.ids)])
    return {"ok": True}


@app.get("/api/sites/{id_}", dependencies=[Depends(require_auth)])
def get_site(id_: int):
    with db.tx() as conn:
        s = db.one(conn.execute("SELECT * FROM sites WHERE id = ?", (id_,)))
        if not s:
            raise HTTPException(404, "site not found")
        s["projects"] = db.rows(conn.execute(f"""
            SELECT p.*, (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_total,
              (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status IN {CLOSED_SQL}) AS task_done,
              (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status IN {OPEN_SQL}) AS task_open
            FROM projects p WHERE site_id = ? ORDER BY p.status = 'done', p.name""", (id_,)))
        s["notes"] = _notes(conn, "site_id", id_)
    return s


@app.patch("/api/sites/{id_}", dependencies=[Depends(require_auth)])
def patch_site(id_: int, body: SiteIn):
    with db.tx() as conn:
        _update(conn, "sites", id_, body.model_dump(exclude_unset=True))
    return {"ok": True}


@app.delete("/api/sites/{id_}", dependencies=[Depends(require_auth)])
def delete_site(id_: int):
    return _delete("sites", id_)


# ---------------------------------------------------------------- projects
@app.post("/api/projects", dependencies=[Depends(require_auth)])
def create_project(body: ProjectIn):
    data = body.model_dump(exclude_unset=True, exclude_none=True)
    if not data.get("name", "").strip() or not data.get("site_id"):
        raise HTTPException(422, "name and site_id required")
    for k in ("start_date", "due_date"):
        if k in data:
            data[k] = _check_date(data[k])
    with db.tx() as conn:
        if not conn.execute("SELECT 1 FROM sites WHERE id = ?", (data["site_id"],)).fetchone():
            raise HTTPException(404, "site not found")
        return {"id": _insert(conn, "projects", data)}


@app.get("/api/projects/{id_}", dependencies=[Depends(require_auth)])
def get_project(id_: int):
    with db.tx() as conn:
        p = db.one(conn.execute(
            "SELECT p.*, s.name AS site_name FROM projects p JOIN sites s ON s.id = p.site_id WHERE p.id = ?", (id_,)))
        if not p:
            raise HTTPException(404, "project not found")
        p["tasks"] = db.rows(conn.execute(
            f"{TASK_LIST_SQL} WHERE t.project_id = ? ORDER BY {STATUS_ORDER}, t.position, t.id", (id_,)))
        subs: dict[int, list] = {}
        for st in db.rows(conn.execute("""
                SELECT x.id, x.task_id, x.title, x.done, x.position FROM subtasks x JOIN tasks t ON t.id = x.task_id
                WHERE t.project_id = ? ORDER BY x.position, x.id""", (id_,))):
            subs.setdefault(st["task_id"], []).append(st)
        for t in p["tasks"]:
            t["subtasks"] = subs.get(t["id"], [])  # for the inline subtask dropdown on cards/rows
        p["notes"] = _notes(conn, "project_id", id_)
    return p


@app.patch("/api/projects/{id_}", dependencies=[Depends(require_auth)])
def patch_project(id_: int, body: ProjectIn):
    data = body.model_dump(exclude_unset=True)
    for k in ("start_date", "due_date"):
        if k in data:
            data[k] = _check_date(data[k])
    with db.tx() as conn:
        _update(conn, "projects", id_, data)
    return {"ok": True}


@app.delete("/api/projects/{id_}", dependencies=[Depends(require_auth)])
def delete_project(id_: int):
    return _delete("projects", id_)


@app.get("/api/projects/{id_}/export.md", dependencies=[Depends(require_auth)])
def export_project(id_: int):
    p = get_project(id_)
    out = [f"# {p['name']}", "", f"- Site: {p['site_name']}", f"- Project no.: {p['project_no'] or '-'}",
           f"- Status: {p['status']}", f"- Start: {p['start_date'] or '-'}  Due: {p['due_date'] or '-'}", ""]
    with db.tx() as conn:
        labels = {s["key"]: s for s in statuses(conn)}
        for t in p["tasks"]:
            st = labels.get(t["status"], {"label": t["status"], "grp": "me"})
            mark = "x" if st["grp"] == "closed" else " "
            meta = [st["label"], t["priority"]] + ([f"due {t['due_date']}"] if t["due_date"] else [])
            out.append(f"## [{mark}] {t['title']}  _({', '.join(meta)})_")
            for sub in db.rows(conn.execute("SELECT * FROM subtasks WHERE task_id = ? ORDER BY position, id", (t["id"],))):
                out.append(f"- [{'x' if sub['done'] else ' '}] {sub['title']}")
            for n in reversed(_notes(conn, "task_id", t["id"])):
                out += ["", f"> **{n['created_at']}**", *[f"> {line}" for line in n["body"].splitlines()]]
            out.append("")
    if p["notes"]:
        out.append("## Project notes")
        for n in reversed(p["notes"]):
            out += ["", f"**{n['created_at']}**", "", n["body"]]
    fname = "".join(c if c.isalnum() or c in "-_" else "_" for c in p["name"])[:60] or "project"
    return PlainTextResponse("\n".join(out), media_type="text/markdown",
                             headers={"Content-Disposition": f'attachment; filename="{fname}.md"'})


# ---------------------------------------------------------------- tasks
def _create_task(conn, body: TaskIn) -> int:
    """Insert one task (+ checklist subtasks) inside the caller's transaction."""
    data = body.model_dump(exclude_unset=True, exclude_none=True)
    tpl_id = data.pop("template_id", None)
    if not data.get("title", "").strip() or not data.get("project_id"):
        raise HTTPException(422, "title and project_id required")
    if "due_date" in data:
        data["due_date"] = _check_date(data["due_date"])
    if not conn.execute("SELECT 1 FROM projects WHERE id = ?", (data["project_id"],)).fetchone():
        raise HTTPException(404, "project not found")
    data.setdefault("status", default_status(conn))
    status_group(conn, data["status"])
    subs = []
    if tpl_id:
        r = conn.execute("SELECT subtasks FROM templates WHERE id = ?", (tpl_id,)).fetchone()
        if not r:
            raise HTTPException(422, "unknown template")
        subs = json.loads(r[0])
    if "position" not in data:  # new tasks go to the top of their column
        data["position"] = conn.execute(
            "SELECT COALESCE(MIN(position), 1) - 1 FROM tasks WHERE project_id = ? AND status = ?",
            (data["project_id"], data["status"])).fetchone()[0]
    tid = _insert(conn, "tasks", data)
    for j, st in enumerate(subs):
        _insert(conn, "subtasks", {"task_id": tid, "title": st, "position": j})
    return tid


@app.post("/api/tasks", dependencies=[Depends(require_auth)])
def create_task(body: TaskIn):
    with db.tx() as conn:
        return {"id": _create_task(conn, body)}


class BulkTasksIn(BaseModel):
    tasks: list[TaskIn] = Field(min_length=1, max_length=100)


@app.post("/api/tasks/bulk", dependencies=[Depends(require_auth)])
def create_tasks_bulk(body: BulkTasksIn):
    """Quick add: many tasks, each to its own project, in one transaction (all or nothing).
    Inserted last-first so that, as each goes to the top of its column, they end up in the order given."""
    ids = []
    with db.tx() as conn:
        for i in reversed(range(len(body.tasks))):
            try:
                ids.append(_create_task(conn, body.tasks[i]))
            except HTTPException as e:
                raise HTTPException(e.status_code, f"task {i + 1}: {e.detail}")
    return {"ids": ids[::-1]}


@app.post("/api/tasks/reorder", dependencies=[Depends(require_auth)])
def reorder_tasks(body: ReorderIn):
    """Board drag & drop: `ids` is the full, ordered list of cards now in column `status`."""
    with db.tx() as conn:
        closed = status_group(conn, body.status) == "closed"
        if body.ids:
            q = ",".join("?" * len(body.ids))
            found = conn.execute(f"SELECT id, status FROM tasks WHERE project_id = ? AND id IN ({q})",
                                 [body.project_id, *body.ids]).fetchall()
            if len(found) != len(set(body.ids)):
                raise HTTPException(422, "task ids do not belong to this project")
            old = dict(found)
            now = _now()
            for i, tid in enumerate(body.ids):
                if old[tid] != body.status:
                    conn.execute("UPDATE tasks SET status = ?, position = ?, updated_at = ?, done_at = ? WHERE id = ?",
                                 (body.status, i, now, date.today().isoformat() if closed else None, tid))
                else:
                    conn.execute("UPDATE tasks SET position = ? WHERE id = ?", (i, tid))
    return {"ok": True}


@app.get("/api/tasks", dependencies=[Depends(require_auth)])
def list_tasks(closed: bool = False):
    """Every task (open only unless closed=1) on active sites, for the Group by page."""
    with db.tx() as conn:
        only_open = "" if closed else f"AND t.status IN {OPEN_SQL}"
        tasks = db.rows(conn.execute(f"{TASK_LIST_SQL} WHERE s.archived = 0 {only_open} ORDER BY t.id"))
    return {"tasks": tasks, "today": date.today().isoformat()}


@app.get("/api/tasks/{id_}", dependencies=[Depends(require_auth)])
def get_task(id_: int):
    with db.tx() as conn:
        t = db.one(conn.execute(f"{TASK_LIST_SQL} WHERE t.id = ?", (id_,)))
        if not t:
            raise HTTPException(404, "task not found")
        subs = db.rows(conn.execute("SELECT * FROM subtasks WHERE task_id = ? ORDER BY position, id", (id_,)))
        for st in subs:
            st["notes"] = _notes(conn, "subtask_id", st["id"])
        t["subtasks"] = subs
        t["notes"] = _notes(conn, "task_id", id_)
    return t


@app.patch("/api/tasks/{id_}", dependencies=[Depends(require_auth)])
def patch_task(id_: int, body: TaskIn):
    data = body.model_dump(exclude_unset=True)
    data.pop("template_id", None)
    if "due_date" in data:
        data["due_date"] = _check_date(data["due_date"])
    with db.tx() as conn:
        if "status" in data:
            closed = status_group(conn, data["status"]) == "closed"
            data["done_at"] = date.today().isoformat() if closed else None
        if data:
            data["updated_at"] = _now()
        _update(conn, "tasks", id_, data)
    return {"ok": True}


@app.delete("/api/tasks/{id_}", dependencies=[Depends(require_auth)])
def delete_task(id_: int):
    return _delete("tasks", id_)


# ---------------------------------------------------------------- subtasks
@app.post("/api/subtasks", dependencies=[Depends(require_auth)])
def create_subtask(body: SubtaskIn):
    data = body.model_dump(exclude_unset=True, exclude_none=True)
    if not data.get("title", "").strip() or not data.get("task_id"):
        raise HTTPException(422, "title and task_id required")
    with db.tx() as conn:
        if not conn.execute("SELECT 1 FROM tasks WHERE id = ?", (data["task_id"],)).fetchone():
            raise HTTPException(404, "task not found")
        data.setdefault("position", conn.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM subtasks WHERE task_id = ?", (data["task_id"],)).fetchone()[0])
        return {"id": _insert(conn, "subtasks", data)}


@app.patch("/api/subtasks/{id_}", dependencies=[Depends(require_auth)])
def patch_subtask(id_: int, body: SubtaskIn):
    data = body.model_dump(exclude_unset=True)
    data.pop("task_id", None)
    with db.tx() as conn:
        _update(conn, "subtasks", id_, data)
    return {"ok": True}


@app.delete("/api/subtasks/{id_}", dependencies=[Depends(require_auth)])
def delete_subtask(id_: int):
    return _delete("subtasks", id_)


# ---------------------------------------------------------------- notes
@app.post("/api/notes", dependencies=[Depends(require_auth)])
def create_note(body: NoteIn):
    data = body.model_dump(exclude_unset=True, exclude_none=True)
    if not data.get("body", "").strip():
        raise HTTPException(422, "body required")
    owners = [k for k in ("site_id", "project_id", "task_id", "subtask_id") if k in data]
    if len(owners) != 1:
        raise HTTPException(422, "exactly one of site_id/project_id/task_id/subtask_id")
    with db.tx() as conn:
        try:
            return {"id": _insert(conn, "notes", data)}
        except db.sqlite3.IntegrityError:
            raise HTTPException(404, "parent not found")


@app.patch("/api/notes/{id_}", dependencies=[Depends(require_auth)])
def patch_note(id_: int, body: NoteIn):
    if not (body.body or "").strip():
        raise HTTPException(422, "body required")
    with db.tx() as conn:
        _update(conn, "notes", id_, {"body": body.body})
    return {"ok": True}


@app.delete("/api/notes/{id_}", dependencies=[Depends(require_auth)])
def delete_note(id_: int):
    return _delete("notes", id_)


# ---------------------------------------------------------------- customization: statuses
def _slug(label: str, taken: set[str]) -> str:
    base = re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")[:24] or "status"
    key, n = base, 2
    while key in taken:
        key, n = f"{base}_{n}", n + 1
    return key


@app.get("/api/statuses", dependencies=[Depends(require_auth)])
def list_statuses():
    with db.tx() as conn:
        rows = statuses(conn)
        used = dict(conn.execute("SELECT status, COUNT(*) FROM tasks GROUP BY status").fetchall())
    for r in rows:
        r["task_count"] = used.get(r["key"], 0)
    return rows


@app.post("/api/statuses", dependencies=[Depends(require_auth)])
def create_status(body: StatusIn):
    data = body.model_dump(exclude_unset=True, exclude_none=True)
    label = (data.get("label") or "").strip()
    if not label:
        raise HTTPException(422, "label required")
    if "color" in data and not COLOR_RE.match(data["color"]):
        raise HTTPException(422, "color must be #rrggbb")
    with db.tx() as conn:
        taken = {r[0] for r in conn.execute("SELECT key FROM statuses")}
        if len(taken) >= 30:
            raise HTTPException(422, "max 30 statuses")
        key = _slug(label, taken)
        pos = conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM statuses").fetchone()[0]
        data.update(key=key, label=label, position=pos)
        for b in ("on_board", "on_dashboard"):
            if b in data:
                data[b] = int(data[b])
        _insert(conn, "statuses", data)
    return {"key": key}


@app.patch("/api/statuses/{key}", dependencies=[Depends(require_auth)])
def patch_status(key: str, body: StatusIn):
    data = body.model_dump(exclude_unset=True, exclude_none=True)
    if "label" in data:
        data["label"] = data["label"].strip()
        if not data["label"]:
            raise HTTPException(422, "label required")
    if "color" in data and not COLOR_RE.match(data["color"]):
        raise HTTPException(422, "color must be #rrggbb")
    for b in ("on_board", "on_dashboard"):
        if b in data:
            data[b] = int(data[b])
    with db.tx() as conn:
        _update(conn, "statuses", key, data, idcol="key")
        if "grp" in data:  # keep done_at consistent with the new group
            if data["grp"] == "closed":
                conn.execute("UPDATE tasks SET done_at = COALESCE(done_at, date('now')) WHERE status = ?", (key,))
            else:
                conn.execute("UPDATE tasks SET done_at = NULL WHERE status = ?", (key,))
    return {"ok": True}


@app.post("/api/statuses/order", dependencies=[Depends(require_auth)])
def order_statuses(body: OrderIn):
    with db.tx() as conn:
        existing = {r[0] for r in conn.execute("SELECT key FROM statuses")}
        if set(body.keys) != existing or len(body.keys) != len(existing):
            raise HTTPException(422, "keys must list every status exactly once")
        conn.executemany("UPDATE statuses SET position = ? WHERE key = ?", [(i, k) for i, k in enumerate(body.keys)])
    return {"ok": True}


@app.delete("/api/statuses/{key}", dependencies=[Depends(require_auth)])
def delete_status(key: str, move_to: Optional[str] = None):
    with db.tx() as conn:
        status_group(conn, key)
        if conn.execute("SELECT COUNT(*) FROM statuses").fetchone()[0] <= 1:
            raise HTTPException(422, "you need at least one status")
        n = conn.execute("SELECT COUNT(*) FROM tasks WHERE status = ?", (key,)).fetchone()[0]
        if n:
            if not move_to or move_to == key:
                raise HTTPException(409, f"{n} task(s) use this status; choose where to move them")
            closed = status_group(conn, move_to) == "closed"
            conn.execute("UPDATE tasks SET status = ?, updated_at = ?, done_at = ? WHERE status = ?",
                         (move_to, _now(), date.today().isoformat() if closed else None, key))
        conn.execute("DELETE FROM statuses WHERE key = ?", (key,))
    return {"ok": True, "moved": n}


# ---------------------------------------------------------------- customization: templates
def _clean_subs(subs):
    return [s.strip()[:300] for s in subs if s and s.strip()]


@app.get("/api/templates", dependencies=[Depends(require_auth)])
def list_templates():
    with db.tx() as conn:
        return templates_list(conn)


@app.post("/api/templates", dependencies=[Depends(require_auth)])
def create_template(body: TemplateIn):
    name = (body.name or "").strip()
    if not name:
        raise HTTPException(422, "name required")
    with db.tx() as conn:
        pos = conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM templates").fetchone()[0]
        return {"id": _insert(conn, "templates", {"name": name, "subtasks": json.dumps(_clean_subs(body.subtasks or [])),
                                                  "position": pos})}


@app.patch("/api/templates/{id_}", dependencies=[Depends(require_auth)])
def patch_template(id_: int, body: TemplateIn):
    data = {}
    if body.name is not None:
        if not body.name.strip():
            raise HTTPException(422, "name required")
        data["name"] = body.name.strip()
    if body.subtasks is not None:
        data["subtasks"] = json.dumps(_clean_subs(body.subtasks))
    with db.tx() as conn:
        _update(conn, "templates", id_, data)
    return {"ok": True}


@app.delete("/api/templates/{id_}", dependencies=[Depends(require_auth)])
def delete_template(id_: int):
    return _delete("templates", id_)


# ---------------------------------------------------------------- customization: settings
@app.get("/api/settings", dependencies=[Depends(require_auth)])
def read_settings():
    with db.tx() as conn:
        return get_settings(conn)


@app.patch("/api/settings", dependencies=[Depends(require_auth)])
def patch_settings(body: SettingsIn):
    data = body.model_dump(exclude_unset=True, exclude_none=True)
    if "week_statuses" in data:
        if not all(STATUS_KEY_RE.match(k) for k in data["week_statuses"]):
            raise HTTPException(422, "week_statuses must be status keys")
        data["week_statuses"] = list(dict.fromkeys(data["week_statuses"]))  # de-dup, keep order
    if "ui_hidden" in data:
        if not all(UI_KEY_RE.match(k) for k in data["ui_hidden"]):
            raise HTTPException(422, "ui_hidden must be <page>.<part> keys")
        data["ui_hidden"] = list(dict.fromkeys(data["ui_hidden"]))
    with db.tx() as conn:
        conn.executemany("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                         [(k, json.dumps(v)) for k, v in data.items()])
        return get_settings(conn)


# ---------------------------------------------------------------- image attachments
MAX_UPLOAD = int(os.environ.get("TASKDUDE_MAX_UPLOAD_MB", "10")) * 1024 * 1024


def sniff_image(head: bytes) -> Optional[str]:
    """Trust the bytes, not the client's Content-Type or file name. SVG is deliberately not allowed (scriptable)."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return None


def cleanup_files(conn, min_age_minutes: int = 60):
    """Delete uploads no note references any more. Fresh uploads get a grace period (note not saved yet)."""
    rows = conn.execute("""
        SELECT id, token FROM files f
        WHERE created_at <= datetime('now', ?)
          AND NOT EXISTS (SELECT 1 FROM notes n WHERE instr(n.body, '(att:' || f.id || ')') > 0)""",
                        (f"-{int(min_age_minutes)} minutes",)).fetchall()
    for fid, token in rows:
        try:
            os.remove(os.path.join(db.FILES_DIR, token))
        except FileNotFoundError:
            pass
        conn.execute("DELETE FROM files WHERE id = ?", (fid,))
    return len(rows)


@app.post("/api/files", dependencies=[Depends(require_auth)])
async def upload_file(request: Request):
    """Raw-body image upload (no multipart parser needed). Returns the id used in ![name](att:<id>)."""
    cl = request.headers.get("content-length")
    if cl and int(cl) > MAX_UPLOAD:
        raise HTTPException(413, f"image too large (max {MAX_UPLOAD // 1048576} MB)")
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > MAX_UPLOAD:
            raise HTTPException(413, f"image too large (max {MAX_UPLOAD // 1048576} MB)")
    mime = sniff_image(bytes(buf[:16]))
    if not mime:
        raise HTTPException(415, "only PNG, JPEG, GIF or WEBP images are allowed")
    from urllib.parse import unquote
    name = re.sub(r"[^\w.\- ]+", "_", unquote(request.headers.get("x-filename", "image")))[:100] or "image"
    token = secrets.token_hex(16)  # random on-disk name; user input never touches the path
    with open(os.path.join(db.FILES_DIR, token), "wb") as f:
        f.write(buf)
    with db.tx() as conn:
        fid = _insert(conn, "files", {"token": token, "mime": mime, "size": len(buf), "name": name})
    return {"id": fid, "name": name, "size": len(buf), "mime": mime}


@app.get("/api/files/{id_}", dependencies=[Depends(require_auth)])
def get_file(id_: int):
    with db.tx() as conn:
        r = db.one(conn.execute("SELECT * FROM files WHERE id = ?", (id_,)))
    path = os.path.join(db.FILES_DIR, r["token"]) if r else None
    if not r or not os.path.exists(path):
        raise HTTPException(404, "file not found")
    resp = FileResponse(path, media_type=r["mime"],
                        headers={"Content-Disposition": "inline", "Cache-Control": "private, max-age=86400"})
    return resp


# ---------------------------------------------------------------- repeating tasks
UNITS = ("day", "week", "month", "year")
MONTH_ABBR = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
PRIORITIES = ("low", "med", "high", "crit")
RULE_COLS = ("title", "project_id", "priority", "tags", "template_id", "every", "unit", "first_due", "lead_days", "end_date", "active")


def advance(r: dict, iso: str) -> str:
    """Next occurrence after `iso`. Month / year rules keep first_due's day (31 -> 30 / 28 / 29 in shorter months)."""
    d = date.fromisoformat(iso)
    if r["unit"] in ("day", "week"):
        return (d + timedelta(days=r["every"] * (7 if r["unit"] == "week" else 1))).isoformat()
    months = d.month - 1 + r["every"] * (12 if r["unit"] == "year" else 1)
    y, m = d.year + months // 12, months % 12 + 1
    return date(y, m, min(int(r["first_due"][8:10]), monthrange(y, m)[1])).isoformat()


def next_after(r: dict, last: Optional[str]) -> str:
    """First occurrence after `last` (or first_due itself when nothing was created yet)."""
    d = r["first_due"]
    for _ in range(5000):
        if not last or d > last:
            break
        d = advance(r, d)
    return d


def fill_title(title: str, iso: str) -> str:
    d = date.fromisoformat(iso)
    return (title.replace("{month}", MONTH_ABBR[d.month - 1]).replace("{year}", str(d.year)).replace("{date}", iso)
            .replace("{week}", f"W{d.isocalendar()[1]:02d}"))[:300]


def _appears(r: dict, due: str) -> str:
    return (date.fromisoformat(due) - timedelta(days=r["lead_days"])).isoformat()


def create_occurrence(conn, r: dict, due: str) -> Optional[int]:
    """Create the rule's task due on `due` (skipped if it already exists) and record it on the rule."""
    if conn.execute("SELECT 1 FROM tasks WHERE recur_id = ? AND due_date = ?", (r["id"], due)).fetchone():
        return None
    tpl = r["template_id"] if r["template_id"] and conn.execute(
        "SELECT 1 FROM templates WHERE id = ?", (r["template_id"],)).fetchone() else None
    tid = _create_task(conn, TaskIn(project_id=r["project_id"], title=fill_title(r["title"], due), priority=r["priority"],
                                    due_date=due, tags=r["tags"], template_id=tpl))
    conn.execute("UPDATE tasks SET recur_id = ? WHERE id = ?", (r["id"], tid))
    conn.execute("UPDATE recurring SET created_count = created_count + 1, last_due = ? WHERE id = ?", (due, r["id"]))
    return tid


def run_repeats(conn) -> int:
    """Create every task whose 'appears' day (due - lead_days) has come. After a long gap (app was off) only the
    latest missed one is created, not a pile of them. Returns how many tasks were made."""
    today, made = date.today().isoformat(), 0
    for r in db.rows(conn.execute("SELECT * FROM recurring WHERE active = 1")):
        due, nd = [], r["next_due"]
        for _ in range(400):
            if (r["end_date"] and nd > r["end_date"]) or _appears(r, nd) > today:
                break
            due.append(nd)
            nd = advance(r, nd)
        if not due:
            continue
        conn.execute("UPDATE recurring SET next_due = ? WHERE id = ?", (nd, r["id"]))
        past = [d for d in due if d < today]
        for d in past[-1:] + [d for d in due if d >= today]:
            made += create_occurrence(conn, r, d) is not None
    return made


def run_repeats_now() -> int:
    """run_repeats in its own write transaction (BEGIN IMMEDIATE, so two runs at once can't both create a task)."""
    conn = db.connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        made = run_repeats(conn)
        conn.commit()
        if made:
            log.info("repeating tasks: created %d", made)
        return made
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def planned(conn, start: str, end: str, site_ids: Optional[list[int]]) -> list[dict]:
    """Occurrences not created yet in [start, end], drawn as ghost chips on the calendar."""
    out = []
    for r in db.rows(conn.execute(f"""
            SELECT r.*, p.name AS project_name, p.project_no, s.id AS site_id, s.name AS site_name
            FROM recurring r JOIN projects p ON p.id = r.project_id JOIN sites s ON s.id = p.site_id
            WHERE r.active = 1 AND s.archived = 0 {_site_filter(site_ids)}""")):
        d = r["next_due"]
        for _ in range(400):
            if d > end or (r["end_date"] and d > r["end_date"]):
                break
            if d >= start:
                out.append({"rule_id": r["id"], "title": fill_title(r["title"], d), "due_date": d, "appears": _appears(r, d),
                            "priority": r["priority"], "project_id": r["project_id"], "project_name": r["project_name"],
                            "project_no": r["project_no"], "site_id": r["site_id"], "site_name": r["site_name"]})
            d = advance(r, d)
    return sorted(out, key=lambda x: (x["due_date"], x["rule_id"]))


class RecurringIn(BaseModel):
    title: Optional[str] = S(300)
    project_id: Optional[int] = None
    priority: Optional[str] = S(10)
    tags: Optional[str] = S(300)
    template_id: Optional[int] = None
    every: Optional[int] = None
    unit: Optional[str] = S(10)
    first_due: Optional[str] = S(10)
    lead_days: Optional[int] = None
    end_date: Optional[str] = S(10)
    active: Optional[bool] = None
    from_task_id: Optional[int] = None   # POST only: turn this existing task into the rule's first one


def _check_rule(conn, b: dict, partial: bool):
    """Same checks and messages as the demo (demo/mock-api.js checkRule)."""
    has = lambda k: not partial or k in b  # noqa: E731
    if has("title") and not (b.get("title") or "").strip():
        raise HTTPException(422, "title required")
    if has("project_id") and not (b.get("project_id") and conn.execute(
            "SELECT 1 FROM projects WHERE id = ?", (b["project_id"],)).fetchone()):
        raise HTTPException(422, "project not found")
    if has("every") and not (isinstance(b.get("every"), int) and 1 <= b["every"] <= 99):
        raise HTTPException(422, "every must be 1-99")
    if has("unit") and b.get("unit") not in UNITS:
        raise HTTPException(422, "unit must be day, week, month or year")
    if has("first_due"):
        if not b.get("first_due"):
            raise HTTPException(422, "first due date required")
        _check_date(b["first_due"])
    if "lead_days" in b and not (isinstance(b["lead_days"], int) and 0 <= b["lead_days"] <= 90):
        raise HTTPException(422, "create-before must be 0-90 days")
    if b.get("end_date"):
        _check_date(b["end_date"])
    if "priority" in b and b["priority"] not in PRIORITIES:
        raise HTTPException(422, "bad priority")
    if b.get("template_id") and not conn.execute("SELECT 1 FROM templates WHERE id = ?", (b["template_id"],)).fetchone():
        raise HTTPException(422, "unknown template")


def _rule_out(conn, id_: int) -> dict:
    r = db.one(conn.execute(f"""
        SELECT r.*, p.name AS project_name, p.project_no, s.id AS site_id, s.name AS site_name,
          (SELECT COUNT(*) FROM tasks t WHERE t.recur_id = r.id AND t.status IN {OPEN_SQL}) AS open_count
        FROM recurring r JOIN projects p ON p.id = r.project_id JOIN sites s ON s.id = p.site_id WHERE r.id = ?""", (id_,)))
    if not r:
        raise HTTPException(404, "repeating rule not found")
    r["ended"] = bool(r["end_date"] and r["next_due"] > r["end_date"])
    return r


@app.get("/api/recurring", dependencies=[Depends(require_auth)])
def list_recurring():
    run_repeats_now()
    with db.tx() as conn:
        ids = [x[0] for x in conn.execute("SELECT id FROM recurring ORDER BY next_due, id")]
        return [_rule_out(conn, i) for i in ids]


@app.post("/api/recurring", dependencies=[Depends(require_auth)])
def create_recurring(body: RecurringIn):
    b = body.model_dump(exclude_unset=True)
    from_task = b.pop("from_task_id", None)
    b.pop("active", None)
    if b.get("every") is None:
        b["every"] = 1
    if b.get("lead_days") is None:
        b["lead_days"] = 7
    with db.tx() as conn:
        _check_rule(conn, b, partial=False)
        r = {"title": b["title"].strip(), "project_id": b["project_id"], "priority": b.get("priority") or "med",
             "tags": (b.get("tags") or "").strip(), "template_id": b.get("template_id") or None, "every": b["every"],
             "unit": b["unit"], "first_due": b["first_due"], "lead_days": b["lead_days"], "end_date": b.get("end_date") or None,
             "active": 1, "created_count": 0, "last_due": None}
        task = None
        if from_task:
            task = conn.execute("SELECT id, due_date FROM tasks WHERE id = ?", (from_task,)).fetchone()
            if not task:
                raise HTTPException(404, "task not found")
            r["last_due"], r["created_count"] = task["due_date"], 1
        r["next_due"] = next_after(r, r["last_due"])
        rid = _insert(conn, "recurring", r)
        if task:
            conn.execute("UPDATE tasks SET recur_id = ? WHERE id = ?", (rid, task["id"]))
    return {"id": rid, "created": run_repeats_now()}


@app.get("/api/recurring/{id_}", dependencies=[Depends(require_auth)])
def get_recurring(id_: int):
    with db.tx() as conn:
        return _rule_out(conn, id_)


@app.patch("/api/recurring/{id_}", dependencies=[Depends(require_auth)])
def patch_recurring(id_: int, body: RecurringIn):
    b = {k: v for k, v in body.model_dump(exclude_unset=True).items() if k in RULE_COLS}
    with db.tx() as conn:
        r = db.one(conn.execute("SELECT * FROM recurring WHERE id = ?", (id_,)))
        if not r:
            raise HTTPException(404, "repeating rule not found")
        _check_rule(conn, b, partial=True)
        if "title" in b:
            b["title"] = b["title"].strip()
        if "tags" in b:
            b["tags"] = (b["tags"] or "").strip()
        if "active" in b:
            b["active"] = 1 if b["active"] else 0
        if "end_date" in b:
            b["end_date"] = b["end_date"] or None
        if "template_id" in b:
            b["template_id"] = b["template_id"] or None
        if any(k in b for k in ("first_due", "every", "unit")):
            b["next_due"] = next_after({**r, **b}, r["last_due"])
        _update(conn, "recurring", id_, b)
    return {"ok": True, "created": run_repeats_now()}


@app.delete("/api/recurring/{id_}", dependencies=[Depends(require_auth)])
def delete_recurring(id_: int):
    """Tasks the rule already created stay; they just lose the link (ON DELETE SET NULL)."""
    return _delete("recurring", id_)


@app.post("/api/recurring/{id_}/run-next", dependencies=[Depends(require_auth)])
def run_next_recurring(id_: int):
    """Create the next task right now, whatever the lead time."""
    with db.tx() as conn:
        r = db.one(conn.execute("SELECT * FROM recurring WHERE id = ?", (id_,)))
        if not r:
            raise HTTPException(404, "repeating rule not found")
        due = r["next_due"]
        if r["end_date"] and due > r["end_date"]:
            raise HTTPException(422, "this repeating rule has ended")
        conn.execute("UPDATE recurring SET next_due = ? WHERE id = ?", (advance(r, due), id_))
        return {"id": create_occurrence(conn, r, due), "due_date": due}


# ---------------------------------------------------------------- backup
@app.get("/api/export.json", dependencies=[Depends(require_auth)])
def export_all():
    with db.tx() as conn:
        data = {t: db.rows(conn.execute(f"SELECT * FROM {t}"))
                for t in ("sites", "projects", "tasks", "subtasks", "notes", "statuses", "templates", "recurring", "settings", "files")}
    return JSONResponse(data, headers={"Content-Disposition": f'attachment; filename="taskdude-{date.today()}.json"'})


@app.get("/healthz")
def healthz():
    return {"ok": True, "version": __version__}


# ---------------------------------------------------------------- static UI
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")
