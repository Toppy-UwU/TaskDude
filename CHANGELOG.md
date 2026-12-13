# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Calendar page**: open tasks by due date in Month or Week view; drag a task to another day to change its due date;
  click a task to open it.
- **Week summary** under the calendar: tasks to handle in the selected week, by status and by site/project, with
  overdue / due this week / no due date counts, and a **Copy for manager** plain-text export.
- New settings (Settings → Calendar & week summary, and inline on the calendar page): statuses that count
  (default New, To do, Pending), include overdue open tasks (default on), which due dates count, week start
  (Monday/Sunday), show closed tasks on the calendar.
- API: `GET /api/calendar`, `GET /api/week-summary`.
- **Quick add tasks** (Dashboard button, or `q`): add many tasks at once, one per row, each with its own project
  (or one project for all rows), optional due date; paste a list to get one task per line. API: `POST /api/tasks/bulk`
  (1-100 tasks, one transaction, kept in the order given).
- **Clickable links in notes**: bare `http(s)://` URLs and `[text](url)` open in a new tab. Only http/https are
  linked; text inside `code` and code blocks is left alone.
- **Group by page**: all tasks grouped by site, project, status or tag, optional second level, include closed,
  collapse / expand. API: `GET /api/tasks[?closed=1]`.
- **Show / hide** on every page: switch off page sections or task-row details (site/project line, tags, counts).
  Saved in the new `ui_hidden` setting (`"<page>.<part>"`).
- **Calendar sites**: choose which sites the calendar and week summary include (All / None / Only one).
  API: `site_ids=1,3` on `/api/calendar` and `/api/week-summary`; the summary returns the included `sites`.
- **Week summary table** `| Site | Project | No. | Task | Status |`, and **Copy for manager** as a rich table
  (Outlook / Teams / Word) or plain `|` text, with a preview.
- **Notebook theme**: cozy light theme that looks like a paper notebook (ruled paper, red margin, sepia ink,
  handwritten headings, highlighter). Bundles the Patrick Hand font (SIL OFL 1.1).

- **Repeating tasks**: rules that repeat every N days / weeks / months / years from a first due date (optional end
  date). Each task is created `lead_days` before it's due (default 7), by a check at startup, every hour and on page
  load; after downtime only the latest missed one is created. Title tokens `{month}` `{year}` `{week}` `{date}`,
  checklist template, priority, tags. Month rules keep the day of the first due date (31st → last day of shorter
  months). New page ↻ Repeating, 🔁 Make repeating / Edit repeat in the task drawer, 🔁 on repeating tasks, planned
  occurrences as dashed chips on the calendar. API: `/api/recurring` (list, create, get, patch, delete,
  `run-next`); `recurring` in `/api/tree`; `planned` in `/api/calendar`. DB: new `recurring` table and
  `tasks.recur_id` (migrated on start; deleting a rule keeps its tasks, deleting a project removes its rules).
- **Filter for "Tasks this week"**: text, Project and Status (multi-select tick boxes, "only", All / None),
  Overdue / Due this week / No due date; summary tiles act as quick filters; Copy for manager copies the filtered
  rows with a `Filter:` line. Client-side only.
- **Click a calendar day to add tasks** due that day (empty spot or ＋), using Quick add. Quick add gets
  **Due for all rows**.

### Changed
- Fixed: pressing Esc right after a dialog opened threw a console error.
- Week summary: the "By site / project" list and task list are replaced by one table.
- Fixed: Quick add rows reused the `qa-row` class of the project page's add-task box (could break its layout).
- Search: a note result is now a clickable card (not an `<a>`), so links inside the note work.
- README: short overview, quick start and screenshots at the top; the full feature list follows.
- Added `.env.example` (the README and `docker-compose.yml` expect a `.env`, but there was no template).
- Restored the offline demo source (`demo/mock-api.js`, `demo/build_demo.py`), which was missing from the repo; the mock now covers the calendar and week summary.

## [1.0.0] - 2026-12-08

First public release under the MIT License.

### Features
- **Hierarchy**: Site (customer) → Project (with project number) → Task → Subtask; notes on every level.
- **Dashboard**: Simple mode (On me / Waiting on others per project) or Detailed mode (every status); workload by site;
  drag to reorder sites; minimize a site to a compact `project | on me | waiting` list.
- **Summaries** on every site and project page.
- **Kanban board** per project: drag & drop between status columns and within a column, Grid (wrapping) or Row layout,
  column picker, per-column quick add, inline subtask dropdown on cards; List view as an alternative.
- **Customization (Settings)**: statuses (add, rename, recolour, reorder, delete with task move, group,
  board/dashboard visibility), checklist templates, default project view, board layout, dashboard detail,
  "due soon" window, theme (System / Light / Dark) and 6 accent colours.
- **Notes**: markdown, code blocks, image attachments (paste, drag & drop, or file picker) with a lightbox viewer.
- **Views**: Today, Due soon, Waiting on others, Overdue; search across tasks, subtasks, tags, project numbers and notes.
- **Export**: project to Markdown; full JSON backup.
- **Offline demo**: `demo/build_demo.py` builds a single-file demo that runs the real UI against an in-browser mock API.

### Security
- Single-password login with constant-time comparison, per-IP lockout, HttpOnly + SameSite=Strict session cookie.
- CSRF protection via a required custom header; strict Content-Security-Policy (no inline script or style attributes).
- Parameterized SQL with allow-listed fields; all user content HTML-escaped.
- Image uploads: type detected from file bytes (PNG, JPEG, GIF, WEBP only; SVG refused), size cap, random file names,
  sandboxed CSP on file responses, authentication required, unreferenced files cleaned up automatically.
- Container: non-root user, read-only root filesystem, all capabilities dropped, `no-new-privileges`, localhost-only port.

### Known limitations
- Single user; no MFA, audit log, or encryption at rest.
- Sessions are in memory (a restart logs you out).
- The JSON backup does not include image files; back up the `/data` volume.
- Behind a reverse proxy or Cloudflare Tunnel, the login lockout sees the proxy's IP, not the visitor's (see `SECURITY.md`).
