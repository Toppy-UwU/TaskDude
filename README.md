# TaskDude

**v1.0.0** · [MIT License](LICENSE) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

**A simple, self-hosted task manager for security and infra engineers who work across many customers.**

Keep every customer, project and task in one place, see your workload at a glance, and tell your manager what's on your plate this week in one click.

![Dashboard](docs/screenshots/dashboard.png)

## In 30 seconds

- **Organized the way you work:** Site (customer) → Project (with project no.) → Task → Subtask. Notes, screenshots and links can go on any level.
- **Dashboard:** what's on you vs waiting on others, per site and project, plus overdue and next tasks.
- **Quick add:** dump many tasks at once from the Dashboard (or press `q`), each with its own project.
- **Repeating tasks:** monthly reports, weekly checks... set it once, the next task shows up on its own before it's due.
- **Kanban board per project:** drag cards to change status.
- **Calendar + week summary:** tasks by due date, and a "how much work this week" report you can copy for your manager.
- **Group by:** see all tasks grouped by site, project, status or tag.
- **Make it yours:** your own statuses, board columns, checklist templates, what counts in the week summary, show/hide any part of a page, Light / Notebook / Dark themes.
- **Self-hosted and private:** one Docker container, SQLite, no cloud, no CDN, no tracking.

## Quick start

```bash
git clone https://github.com/Toppy-UwU/TaskDude.git && cd TaskDude
cp .env.example .env
sed -i "s|^TASKDUDE_PASSWORD=.*|TASKDUDE_PASSWORD=$(openssl rand -base64 24)|" .env
grep TASKDUDE_PASSWORD .env      # your login password
docker compose up -d --build     # then open http://127.0.0.1:8080
```

Want sample data to click around? Set `TASKDUDE_SEED_DEMO=1` in `.env` before the first start.
Or build the **offline demo** (one HTML file, data resets on reload): `python demo/build_demo.py`.

## Screenshots

| Kanban board | Task with subtasks and notes |
|---|---|
| ![Kanban board](docs/screenshots/board.png) | ![Task drawer](docs/screenshots/task.png) |
| **Calendar** | **Week summary for your manager** |
| ![Calendar](docs/screenshots/calendar.png) | ![Week summary](docs/screenshots/week-summary.png) |

<details><summary>Dark mode</summary>

![Calendar in dark mode](docs/screenshots/calendar-dark.png)
</details>

## Features (full list)

- **Dashboard** (home page): **Simple** mode (default) shows per project how many tasks are **On me** vs **Waiting on others**, plus a done bar, overdue and the next task. **Detailed** mode shows every status. Switch at the top right of the dashboard or in Settings.
  - **Reorder sites** by dragging ⋮⋮ on a site card (the sidebar follows). **Minimize** a site (▾/▸) to a compact `project | on me | waiting` list; Expand all / Minimize all. Saved on the server.
- **Quick add tasks** (button on the Dashboard, or press `q` anywhere): type as many tasks as you want, one per row, and pick a **project for each row** (or set one for all rows). `Enter` adds a row, pasting several lines makes several tasks (bullets like `-`, `*`, `1.` are removed), an optional due date per row (or **Due for all rows**), `Ctrl+Enter` saves. All rows are saved together or not at all.
- **Repeating tasks** (sidebar → ↻ Repeating, or **🔁 Make repeating** on any task): repeat every N days / weeks / months / years from a first due date, optional end date. Each task is created **N days before it's due** (default 7), so a monthly report shows up a week ahead. Titles can use `{month}`, `{year}`, `{week}`, `{date}` (e.g. `Monthly report ({month})` → `Monthly report (Jan)`), and a checklist template fills the subtasks. A month rule on the 31st uses the last day of shorter months. Pause / resume, **Create next now**, edit, delete (tasks already created stay). Repeating tasks show 🔁, and the next ones appear as dashed "planned" chips on the calendar. Missed while the app was off? Only the latest one is created, not a pile.
- **Calendar** (sidebar → Calendar): open tasks on their due date, Month or Week view. Drag a task to another day to change its due date. Click the day number to pick which week the summary below shows.
  - **Add tasks on a day**: click an empty spot in a day (or its **＋**). Quick add opens with that due date on every row.
  - **Sites: All ▾** picks which sites the calendar and week summary include (tick / untick, All, None, Only one site). Remembered per browser.
  - **Week summary** for reporting to your manager: how many tasks you have to handle that week, by status, plus overdue, due this week and no due date, and a table **| Site | Project | No. | Task | Status |**. **📋 Copy for manager** copies it as a real table (pastes as a grid into Outlook, Teams or Word) or as plain `|` text.
  - **Filter the "Tasks this week" table**: text (task, project, No., tag, site), **Project** and **Status** tick-box lists (pick several, "only", All / None), and All / Overdue / Due this week / No due date. The summary tiles are quick filters too. **Copy for manager** then copies just what you filtered, with a `Filter:` line.
  - **What counts is customizable**: toggle statuses on/off right on the page (default: New, To do, Pending), add every **overdue** open task (on by default), and choose which due dates count (any / this week only / this week or none). Week start (Mon/Sun) and showing closed tasks are in Settings.
- **Summary on every site and project page**: On me / Waiting / Due soon / Overdue / Done, for just that site or project
- **Kanban board** per project (each card/row has a ▸ ☑ dropdown to tick or add subtasks inline): drag cards between status columns to change status, or up/down to reorder. Works with touch too (long-press to drag). Pick the visible columns with **Columns ▾**. Layout: **Grid** (columns wrap onto new rows, default) or **Row** (one row, scroll sideways). Switch between Board and List per project.
- **Customization (⚙ Settings)**. Everything here is stored in the DB, no code edits needed:
  - **Statuses**: add, rename, recolour, reorder (drag), delete (its tasks move to a status you choose)
  - Each status has a **group**: *On me* (your workload), *Waiting on others*, or *Closed* (finished, never overdue)
  - Per status: show as a **Board** column, show as a **Dashboard** counter
  - **Checklist templates**: add/edit/delete; pick one when adding a task to pre-fill its subtasks
  - Defaults: project view (Board/List), board layout (Grid/Row), dashboard detail (Simple/Detailed), the "due soon" window in days
- **Group by** (sidebar → Group by): all open tasks grouped by **site, project, status or tag**, with an optional second level ("then by"), overdue counts per group, include closed, collapse / expand.
- **👁 Show / hide** on every page: untick the parts you don't need (summary tiles, workload, site cards, calendar, summary table, notes...) and, on task lists, the site/project line, tags or counts. Saved on the server, so it follows you to other devices.
- **Appearance**: System / Light / **Notebook** / Dark theme (☀/☾ in the sidebar, or Settings) and 6 accent colours. Notebook is a cozy paper-notebook look: cream ruled paper with a red margin, sepia ink, handwritten headings, highlighter for the active item. Fonts are bundled, no CDN (Nunito; Patrick Hand for Notebook headings).
- Views across all sites: **Today**, **Due in N days**, **Waiting on others**, **Overdue**
- Timestamped notes with markdown, `inline code` and ```code blocks``` for pasting CLI output. URLs (`https://...`) and `[text](https://...)` become clickable links that open in a new tab
- **Images in notes** (site, project, task and subtask notes): paste a screenshot (Ctrl+V), drag & drop, or click 📎. Click a thumbnail to view it full size.
- Export a project to Markdown (for reports and handover), plus a full JSON backup (including your customization)
- Search across tasks, subtasks, tags, project numbers and notes
- Shortcuts: `/` search · `q` quick add tasks · `n` new task (on a project page) · `Esc` close · `Ctrl+Enter` save note

Upgrading? The DB migrates itself on start: adds the `recurring` table and `tasks.recur_id`, `project_no`, the `statuses` / `templates` / `settings` tables with defaults, and renames the v1 statuses `doing` → `in_progress` and `waiting` → `pending`.

Third-party code, vendored in `app/static/vendor/` (no CDN): SortableJS 1.15.7 (MIT), Nunito variable font via Fontsource 5.3.0 (SIL OFL 1.1).

Stack: FastAPI + SQLite + vanilla JS. No build step, no CDN, no external calls.

## Run it (Docker, in detail)

```bash
cp .env.example .env
# set a strong password
sed -i "s|^TASKDUDE_PASSWORD=.*|TASKDUDE_PASSWORD=$(openssl rand -base64 24)|" .env
grep TASKDUDE_PASSWORD .env       # copy it to your password manager
# optional: TASKDUDE_SEED_DEMO=1 to start with demo data

docker compose up -d --build
# open http://127.0.0.1:8080
```

Data is stored in the named volume `taskdude-data` (`/data/taskdude.db`).

### Proxmox notes
Run it in a small Debian LXC or VM with Docker. Unprivileged LXC + Docker needs `nesting=1` (and usually `keyctl=1`) in the CT options, or just use a VM.
The compose file binds to `127.0.0.1` only. To reach it from your laptop, either:
- change the port to `"<LAN-IP>:8080:8080"` and firewall it to your admin subnet, or
- (better) put a reverse proxy with TLS in front (Caddy, Nginx, Traefik) and set `TASKDUDE_COOKIE_SECURE=1`.

Example Caddyfile:
```
tasks.lab.local {
    tls internal
    reverse_proxy 127.0.0.1:8080
}
```

## Run without Docker

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.lock   # exact, tested versions
TASKDUDE_DB=./data/taskdude.db TASKDUDE_PASSWORD='something-long' \
  uvicorn app.main:app --host 127.0.0.1 --port 8080
```

## Image attachments: how they're handled
- Stored in `/data/files/` (same volume as the DB) under random 128-bit names. Your file name is never used as a path.
- Type is detected from the **file bytes** (PNG, JPEG, GIF, WEBP), not the extension. **SVG is refused** because it can carry script.
- Max size: `TASKDUDE_MAX_UPLOAD_MB` (default 10).
- Served only to logged-in sessions, with `Content-Security-Policy: default-src 'none'; sandbox` and `nosniff`.
- Images no note references any more (note/task/project deleted) are removed automatically after a 1-hour grace period.

## Backup / restore
- In-app: sidebar → **Backup (JSON)** (export only; this is your readable copy). It does **not** contain image bytes, so back up the volume too.
- Full DB copy (consistent while running):
  ```bash
  docker exec taskdude python -c "import sqlite3; s=sqlite3.connect('/data/taskdude.db'); d=sqlite3.connect('/data/backup.db'); s.backup(d)"
  docker cp taskdude:/data/backup.db ./taskdude-$(date +%F).db
  docker cp taskdude:/data/files ./taskdude-files-$(date +%F)   # note images
  ```
- Restore: stop the container, copy the `.db` back into the volume as `/data/taskdude.db`, then start it again.

## Security model (single user)
| Control | How |
|---|---|
| Auth | One password (`TASKDUDE_PASSWORD`), constant-time compare. If it's unset, a random one is generated and printed to the logs. |
| Brute force | 5 failed logins per IP per 5 min → HTTP 429 |
| Session | Random 256-bit token, `HttpOnly`, `SameSite=Strict`, optional `Secure`, 12 h TTL, kept in memory (a restart logs you out) |
| CSRF | SameSite=Strict, plus every write needs the `X-TaskDude: 1` header (which forces a CORS preflight) |
| XSS | Strict CSP (`script-src 'self'`, no inline), all user data HTML-escaped, markdown renderer escapes first; note links are `http(s)` only, open with `rel="noopener noreferrer"` |
| SQLi | Parameterized queries only; column names come from a whitelist (Pydantic models) |
| Headers | CSP, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, `no-store` on API |
| Container | Non-root uid 10001, read-only rootfs, `cap_drop: ALL`, `no-new-privileges`, localhost bind |
| Secrets | The **Credential reference** field is meant for a *pointer* (e.g. `vault: acme/faz-admin`). Do not store passwords in TaskDude, because the DB is not encrypted at rest. |

Not included (yet): multi-user/roles, MFA, audit log, encryption at rest. If you need MFA, put it behind an auth proxy (Authelia, authentik, Cloudflare Access) or a VPN.

⚠️ **Exposing it to the internet?** Read [SECURITY.md](SECURITY.md) first. Behind a reverse proxy or Cloudflare Tunnel, the login lockout sees the proxy's IP (known issue in 1.0.0).

## API (quick ref)
All under `/api`, JSON, cookie auth, and writes need the `X-TaskDude: 1` header.
`GET /tree` · `GET /views/{today|week|attention|overdue}` · `GET /search?q=`
`GET /calendar?start=YYYY-MM-DD&end=YYYY-MM-DD[&site_ids=1,3]` (max 62 days) · `GET /week-summary[?start=YYYY-MM-DD][&site_ids=1,3]` (any day; snaps to the week start; `site_ids=` empty = no sites, absent = all)
`GET /tasks[?closed=1]` (all open tasks, or all tasks, on active sites)
`POST /tasks/bulk` `{"tasks": [{"title", "project_id", "due_date"?, ...}]}` (1-100, all or nothing)
`GET|POST /recurring` · `GET|PATCH|DELETE /recurring/{id}` · `POST /recurring/{id}/run-next` (rule: `title, project_id, every, unit (day|week|month|year), first_due, lead_days, end_date?, priority?, tags?, template_id?`; POST also takes `from_task_id`). `/tree` returns `recurring`, `/calendar` returns `planned`.
`POST|GET|PATCH|DELETE /sites[/id]`, `/projects[/id]` (POST accepts `template`), `/tasks[/id]`, `/subtasks[/id]`, `/notes[/id]`
`GET /projects/{id}/export.md` · `GET /export.json`

## Project files
| File | Purpose |
|---|---|
| `requirements.lock` | Exact, tested dependency versions (used by the Dockerfile) |
| `requirements.txt` | Top-level dependencies, for upgrading: install, test, then refresh the lock with `pip freeze` |
| `.env.example` | All settings with comments. Copy to `.env` |
| `demo/` | Offline single-file demo: `python demo/build_demo.py` → `demo/taskdude-demo.html` (open it in a browser, no server needed) |
| `docs/screenshots/` | Images used in this README |

## License
TaskDude is released under the **MIT License**, see [LICENSE](LICENSE).
Bundled third-party components (SortableJS, MIT; Nunito font, SIL OFL 1.1) keep their own licenses, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
