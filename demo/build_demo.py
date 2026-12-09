# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Podch and TaskDude contributors
"""Build the offline demo: one self-contained HTML file (no server, no CDN, no network).

It inlines the real UI (index.html, theme.js, style.css, app.js), SortableJS, the Nunito font (base64),
a snapshot of the seeded demo DB, and demo/mock-api.js (an in-browser fake of the API).
Data lives in the page only and resets on reload; dates are shifted so "today" stays today.

    pip install -r requirements.lock      # the seeding code imports the app
    python demo/build_demo.py             # -> demo/taskdude-demo.html
"""
import base64
import json
import os
import sys
import tempfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "app" / "static"
OUT = ROOT / "demo" / "taskdude-demo.html"
SEARCH_META = ('<meta name="claude:search" content="Interactive offline demo of TaskDude, a self-hosted task manager for '
               'security and infrastructure engineers. Click through sample customer sites, projects, a Kanban board, '
               'a calendar with a weekly workload summary, and settings. Data stays in the page and resets on reload. '
               'Similar to a personal Trello or Jira board.">')


def snapshot() -> dict:
    """Seed a throwaway DB with the demo data and dump it."""
    tmp = tempfile.mkdtemp(prefix="taskdude-demo-")
    os.environ["TASKDUDE_DB"] = str(Path(tmp) / "demo.db")
    os.environ.setdefault("TASKDUDE_PASSWORD", "demo-build-only")
    sys.path.insert(0, str(ROOT))
    from app import __version__, db  # noqa: E402
    from app.seed import seed_if_empty  # noqa: E402

    db.init_db()
    seed_if_empty()
    with db.tx() as conn:
        data = {t: db.rows(conn.execute(f"SELECT * FROM {t}"))
                for t in ("sites", "projects", "tasks", "subtasks", "notes", "statuses", "templates")}
        data["settings"] = {k: json.loads(v) for k, v in conn.execute("SELECT key, value FROM settings")
                            if k != "templates_seeded"}
    data["snapshot_date"] = date.today().isoformat()
    data["version"] = __version__
    return data


def inline_js(code: str) -> str:
    assert "</script" not in code.lower(), "inlined JS must not contain </script"
    return f"<script>\n{code}\n</script>"


def build() -> Path:
    html = (STATIC / "index.html").read_text()
    css = (STATIC / "style.css").read_text()
    for f in sorted((STATIC / "vendor" / "fonts").glob("*.woff2")):  # every bundled font becomes a data: URI
        css = css.replace(f"/static/vendor/fonts/{f.name}", "data:font/woff2;base64," + base64.b64encode(f.read_bytes()).decode())
    payload = json.dumps(snapshot(), ensure_ascii=False).replace("</", "<\\/")  # notes can't close the <script>

    def swap(old: str, new: str) -> None:
        nonlocal html
        assert old in html, f"index.html changed, update build_demo.py: {old!r} not found"
        html = html.replace(old, new)

    swap("<title>TaskDude</title>", "<title>TaskDude demo</title>\n" + SEARCH_META)
    swap('<script src="/static/theme.js"></script>', inline_js((STATIC / "theme.js").read_text()))
    swap('<link rel="stylesheet" href="/static/style.css">', f"<style>\n{css}\n</style>")
    swap('<script src="/static/vendor/sortable-1.15.7.min.js"></script>',
         inline_js((STATIC / "vendor" / "sortable-1.15.7.min.js").read_text()))
    swap('<script src="/static/app.js"></script>',
         f"<script>window.TD_DEMO_DATA = {payload};</script>\n"
         + inline_js((ROOT / "demo" / "mock-api.js").read_text()) + "\n"
         + inline_js((STATIC / "app.js").read_text()))
    assert "/static/" not in html, "demo still points at /static/ (would need a server)"
    OUT.write_text(html)
    return OUT


if __name__ == "__main__":
    out = build()
    print(f"wrote {out.relative_to(ROOT)} ({out.stat().st_size // 1024} KB)")
