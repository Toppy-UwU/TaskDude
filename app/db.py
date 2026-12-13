# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Podch and TaskDude contributors
"""SQLite storage for TaskDude.

Hierarchy: site -> project -> task -> subtask. Notes can hang off any level.
Deleting a parent cascades to everything below it (FKs with ON DELETE CASCADE).
"""
import os
import sqlite3
from contextlib import contextmanager

DB_PATH = os.environ.get("TASKDUDE_DB", "/data/taskdude.db")
FILES_DIR = os.path.join(os.path.dirname(DB_PATH) or ".", "files")

SCHEMA = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sites (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL,
    contact       TEXT NOT NULL DEFAULT '',
    access        TEXT NOT NULL DEFAULT '',   -- e.g. "VPN -> jump host 10.0.0.5"
    maint_window  TEXT NOT NULL DEFAULT '',
    cred_ref      TEXT NOT NULL DEFAULT '',   -- pointer to vault entry, never the secret
    archived      INTEGER NOT NULL DEFAULT 0,
    position      INTEGER NOT NULL DEFAULT 0, -- user-defined order (drag on dashboard)
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS projects (
    id          INTEGER PRIMARY KEY,
    site_id     INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    project_no  TEXT NOT NULL DEFAULT '',          -- customer / internal project number
    type        TEXT NOT NULL DEFAULT 'general',   -- legacy, unused by UI
    status      TEXT NOT NULL DEFAULT 'active',  -- active | on_hold | done
    start_date  TEXT,
    due_date    TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tasks (
    id          INTEGER PRIMARY KEY,
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'new',     -- see STATUSES in main.py
    priority    TEXT NOT NULL DEFAULT 'med',     -- low | med | high | crit
    due_date    TEXT,
    tags        TEXT NOT NULL DEFAULT '',        -- comma separated
    position    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
    done_at     TEXT,
    recur_id    INTEGER REFERENCES recurring(id) ON DELETE SET NULL  -- made by this repeating rule
);

CREATE TABLE IF NOT EXISTS subtasks (
    id        INTEGER PRIMARY KEY,
    task_id   INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    title     TEXT NOT NULL,
    done      INTEGER NOT NULL DEFAULT 0,
    position  INTEGER NOT NULL DEFAULT 0
);

-- A note belongs to exactly one of the four levels.
CREATE TABLE IF NOT EXISTS notes (
    id          INTEGER PRIMARY KEY,
    site_id     INTEGER REFERENCES sites(id)    ON DELETE CASCADE,
    project_id  INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    task_id     INTEGER REFERENCES tasks(id)    ON DELETE CASCADE,
    subtask_id  INTEGER REFERENCES subtasks(id) ON DELETE CASCADE,
    body        TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK ((site_id IS NOT NULL) + (project_id IS NOT NULL)
         + (task_id IS NOT NULL) + (subtask_id IS NOT NULL) = 1)
);

-- Customizable task statuses (edited in Settings). grp: me = on you, other = waiting on others, closed.
CREATE TABLE IF NOT EXISTS statuses (
    key           TEXT PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 30 AND key NOT GLOB '*[^a-z0-9_]*'),
    label         TEXT NOT NULL,
    color         TEXT NOT NULL DEFAULT '#8b96a3',
    grp           TEXT NOT NULL DEFAULT 'me' CHECK (grp IN ('me', 'other', 'closed')),
    position      INTEGER NOT NULL DEFAULT 0,
    on_board      INTEGER NOT NULL DEFAULT 1,
    on_dashboard  INTEGER NOT NULL DEFAULT 1
);

-- Checklist templates (subtasks = JSON array of strings)
CREATE TABLE IF NOT EXISTS templates (
    id        INTEGER PRIMARY KEY,
    name      TEXT NOT NULL,
    subtasks  TEXT NOT NULL DEFAULT '[]',
    position  INTEGER NOT NULL DEFAULT 0
);

-- Uploaded images referenced from note bodies as ![name](att:<id>). Bytes live in <db dir>/files/<token>.
CREATE TABLE IF NOT EXISTS files (
    id          INTEGER PRIMARY KEY,
    token       TEXT NOT NULL UNIQUE,
    mime        TEXT NOT NULL,
    size        INTEGER NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Repeating tasks: each rule creates its next task `lead_days` before it is due (see run_repeats in main.py).
-- Month / year rules keep the day of first_due (31st -> last day of shorter months).
CREATE TABLE IF NOT EXISTS recurring (
    id             INTEGER PRIMARY KEY,
    project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title          TEXT NOT NULL,                  -- may hold {month} {year} {date} {week}
    priority       TEXT NOT NULL DEFAULT 'med',
    tags           TEXT NOT NULL DEFAULT '',
    template_id    INTEGER REFERENCES templates(id) ON DELETE SET NULL,
    every          INTEGER NOT NULL DEFAULT 1 CHECK (every BETWEEN 1 AND 99),
    unit           TEXT NOT NULL CHECK (unit IN ('day', 'week', 'month', 'year')),
    first_due      TEXT NOT NULL,
    lead_days      INTEGER NOT NULL DEFAULT 7 CHECK (lead_days BETWEEN 0 AND 90),
    end_date       TEXT,
    next_due       TEXT NOT NULL,                  -- due date of the next task not created yet
    last_due       TEXT,                           -- due date of the last task created
    created_count  INTEGER NOT NULL DEFAULT 0,
    active         INTEGER NOT NULL DEFAULT 1,
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL      -- JSON
);

CREATE INDEX IF NOT EXISTS ix_projects_site ON projects(site_id);
CREATE INDEX IF NOT EXISTS ix_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS ix_tasks_status_due ON tasks(status, due_date);
CREATE INDEX IF NOT EXISTS ix_subtasks_task ON subtasks(task_id);
CREATE INDEX IF NOT EXISTS ix_notes_site ON notes(site_id);
CREATE INDEX IF NOT EXISTS ix_notes_project ON notes(project_id);
CREATE INDEX IF NOT EXISTS ix_notes_task ON notes(task_id);
CREATE INDEX IF NOT EXISTS ix_notes_subtask ON notes(subtask_id);
CREATE INDEX IF NOT EXISTS ix_recurring_project ON recurring(project_id);
"""


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def init_db() -> None:
    d = os.path.dirname(DB_PATH)
    if d:
        os.makedirs(d, exist_ok=True)
    os.makedirs(FILES_DIR, exist_ok=True)
    with connect() as conn:
        conn.executescript(SCHEMA)
        migrate(conn)


DEFAULT_STATUSES = [
    # key, label, color, group, on_board, on_dashboard
    ("new", "New", "#b392f0", "me", 1, 1),
    ("todo", "To do", "#adbac7", "me", 1, 1),
    ("in_progress", "In progress", "#58a6ff", "me", 1, 1),
    ("pending", "Pending", "#e3b341", "other", 1, 1),
    ("blocked", "Blocked", "#f0883e", "other", 1, 1),
    ("done", "Done", "#3fb950", "closed", 0, 1),
    ("cancelled", "Cancelled", "#6e7681", "closed", 0, 1),
]


def migrate(conn: sqlite3.Connection) -> None:
    """Idempotent upgrades + first-run defaults."""
    import json
    from .templates import DEFAULT_TEMPLATES
    if not conn.execute("SELECT 1 FROM statuses LIMIT 1").fetchone():
        conn.executemany(
            "INSERT INTO statuses (key, label, color, grp, position, on_board, on_dashboard) VALUES (?,?,?,?,?,?,?)",
            [(k, lbl, c, g, i, b, dsh) for i, (k, lbl, c, g, b, dsh) in enumerate(DEFAULT_STATUSES)])
    if not conn.execute("SELECT 1 FROM settings WHERE key = 'templates_seeded'").fetchone():
        conn.executemany("INSERT INTO templates (name, subtasks, position) VALUES (?,?,?)",
                         [(v["label"], json.dumps(v["subtasks"]), i) for i, v in enumerate(DEFAULT_TEMPLATES.values())])
        conn.execute("INSERT INTO settings (key, value) VALUES ('templates_seeded', 'true')")
    if "position" not in {r[1] for r in conn.execute("PRAGMA table_info(sites)")}:
        conn.execute("ALTER TABLE sites ADD COLUMN position INTEGER NOT NULL DEFAULT 0")
        # keep today's alphabetical order as the starting point
        for i, (sid,) in enumerate(conn.execute("SELECT id FROM sites ORDER BY name COLLATE NOCASE").fetchall()):
            conn.execute("UPDATE sites SET position = ? WHERE id = ?", (i, sid))
    cols = {r[1] for r in conn.execute("PRAGMA table_info(projects)")}
    if "project_no" not in cols:
        conn.execute("ALTER TABLE projects ADD COLUMN project_no TEXT NOT NULL DEFAULT ''")
    if "recur_id" not in {r[1] for r in conn.execute("PRAGMA table_info(tasks)")}:
        conn.execute("ALTER TABLE tasks ADD COLUMN recur_id INTEGER REFERENCES recurring(id) ON DELETE SET NULL")
    conn.execute("CREATE INDEX IF NOT EXISTS ix_tasks_recur ON tasks(recur_id, due_date)")
    # v1 status names -> v2
    conn.execute("UPDATE tasks SET status = 'in_progress' WHERE status = 'doing'")
    conn.execute("UPDATE tasks SET status = 'pending' WHERE status = 'waiting'")


@contextmanager
def tx():
    conn = connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def rows(cur) -> list[dict]:
    return [dict(r) for r in cur.fetchall()]


def one(cur) -> dict | None:
    r = cur.fetchone()
    return dict(r) if r else None
