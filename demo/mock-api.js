'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Podch and TaskDude contributors
/* In-browser fake backend for the demo build. Mirrors the FastAPI endpoints in app/main.py closely enough to click around.
   Data comes from window.TD_DEMO_DATA (a snapshot of the seeded DB); dates are shifted so "today" stays today. */
(function () {
  const D = JSON.parse(JSON.stringify(window.TD_DEMO_DATA));
  const pad = (n) => String(n).padStart(2, '0');
  const localISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => localISO(new Date());
  const addDays = (iso, n) => { const d = new Date(iso.slice(0, 10) + 'T00:00:00'); d.setDate(d.getDate() + n); return localISO(d) + iso.slice(10); };
  const shift = Math.round((new Date(today() + 'T00:00:00') - new Date(D.snapshot_date + 'T00:00:00')) / 864e5);
  D.tasks.forEach((t) => { if (!('recur_id' in t)) t.recur_id = null; });
  for (const t of ['sites', 'projects', 'tasks', 'subtasks', 'notes']) {
    for (const r of D[t]) for (const k of ['created_at', 'updated_at', 'done_at', 'start_date', 'due_date']) if (r[k]) r[k] = addDays(r[k], shift);
  }
  D.templates.forEach((t) => { t.subtasks = JSON.parse(t.subtasks); });
  // keep in sync with DEFAULT_SETTINGS in app/main.py
  D.settings = { default_project_view: 'board', due_soon_days: 7, dashboard_mode: 'simple', board_layout: 'grid', dash_collapsed: [], theme: 'system', accent: 'teal',
    week_start: 'mon', week_statuses: ['new', 'todo', 'pending'], week_overdue: true, week_scope: 'any', calendar_show_closed: false, ui_hidden: [], ...D.settings };

  /* ---- repeating tasks (mirror of /api/recurring): a rule creates its next task `lead_days` before it's due */
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dim = (y, m) => new Date(y, m + 1, 0).getDate();
  function advance(r, iso) { // next occurrence after `iso`, anchored on the first due date's day
    if (r.unit === 'day' || r.unit === 'week') return addDays(iso, r.every * (r.unit === 'week' ? 7 : 1));
    const d = new Date(iso + 'T00:00:00'); const anchor = +r.first_due.slice(8, 10);
    const months = d.getMonth() + r.every * (r.unit === 'year' ? 12 : 1);
    const y = d.getFullYear() + Math.floor(months / 12); const m = ((months % 12) + 12) % 12;
    return localISO(new Date(y, m, Math.min(anchor, dim(y, m))));
  }
  function isoWeek(iso) {
    const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
    const w1 = new Date(d.getFullYear(), 0, 4);
    return 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7);
  }
  const fillTitle = (title, iso) => title.replace(/\{month\}/g, MONTHS[+iso.slice(5, 7) - 1]).replace(/\{year\}/g, iso.slice(0, 4))
    .replace(/\{date\}/g, iso).replace(/\{week\}/g, 'W' + String(isoWeek(iso)).padStart(2, '0'));
  D.recurring = [];

  const nowTs = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
  const nextId = (t) => D[t].reduce((m, r) => Math.max(m, r.id), 0) + 1;
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const err = (detail) => { throw new Error(detail); };
  const byId = (t, id) => D[t].find((r) => r.id === id) || err(`${t.slice(0, -1)} not found`);
  const sts = () => D.statuses.slice().sort((a, b) => a.position - b.position || a.key.localeCompare(b.key));
  const st = (k) => D.statuses.find((x) => x.key === k);
  const grp = (k) => (st(k) || {}).grp;
  const isOpen = (t) => st(t.status) && grp(t.status) !== 'closed';
  const PO = { crit: 0, high: 1, med: 2, low: 3 };
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  const bySite = (a, b) => (a.position || 0) - (b.position || 0) || byName(a, b);
  const notesOf = (k, id) => D.notes.filter((n) => n[k] === id).sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
  const soon = () => addDays(today(), D.settings.due_soon_days);
  const enrich = (t) => {
    const p = byId('projects', t.project_id); const s = byId('sites', p.site_id);
    const subs = D.subtasks.filter((x) => x.task_id === t.id);
    return { ...t, project_name: p.name, project_no: p.project_no, site_id: p.site_id, site_name: s.name, sub_total: subs.length,
      sub_done: subs.filter((x) => x.done).length, note_count: D.notes.filter((n) => n.task_id === t.id).length };
  };
  const projStats = (p) => {
    const ts = D.tasks.filter((t) => t.project_id === p.id);
    return { ...p, task_total: ts.length, task_done: ts.filter((t) => grp(t.status) === 'closed').length, task_open: ts.filter(isOpen).length,
      task_stuck: ts.filter((t) => grp(t.status) === 'other').length };
  };
  const VIEWS = {
    today: (t) => isOpen(t) && (t.status === 'in_progress' || (t.due_date && t.due_date <= today())),
    week: (t) => isOpen(t) && t.due_date && t.due_date <= soon(),
    attention: (t) => grp(t.status) === 'other',
    overdue: (t) => isOpen(t) && t.due_date && t.due_date < today(),
  };
  const cmpView = (a, b) => (!a.due_date - !b.due_date) || (a.due_date || '').localeCompare(b.due_date || '') || PO[a.priority] - PO[b.priority];
  const stPos = (k) => (st(k) ? st(k).position : 999);

  function del(table, id) {
    if (table === 'notes' || table === 'templates') { byId(table, id); D[table] = D[table].filter((n) => n.id !== id); return { ok: true }; }
    byId(table, id);
    const kill = { sites: [], projects: [], tasks: [], subtasks: [] };
    kill[table].push(id);
    D.projects.filter((p) => kill.sites.includes(p.site_id)).forEach((p) => kill.projects.push(p.id));
    D.tasks.filter((t) => kill.projects.includes(t.project_id)).forEach((t) => kill.tasks.push(t.id));
    D.subtasks.filter((s) => kill.tasks.includes(s.task_id)).forEach((s) => kill.subtasks.push(s.id));
    D.notes = D.notes.filter((n) => !(kill.sites.includes(n.site_id) || kill.projects.includes(n.project_id) || kill.tasks.includes(n.task_id) || kill.subtasks.includes(n.subtask_id)));
    D.subtasks = D.subtasks.filter((s) => !kill.subtasks.includes(s.id));
    D.tasks = D.tasks.filter((t) => !kill.tasks.includes(t.id));
    D.projects = D.projects.filter((p) => !kill.projects.includes(p.id));
    D.sites = D.sites.filter((s) => !kill.sites.includes(s.id));
    return { ok: true };
  }
  const insert = (table, row) => { const id = nextId(table); D[table].push({ id, created_at: nowTs(), ...row }); return id; };
  const checkColor = (c) => { if (c !== undefined && !/^#[0-9a-fA-F]{6}$/.test(c)) err('color must be #rrggbb'); };
  const slug = (label) => {
    const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'status';
    let key = base; let n = 2; while (st(key)) key = `${base}_${n++}`; return key;
  };

  function getProject(id) {
    const pr = byId('projects', id);
    return { ...pr, site_name: byId('sites', pr.site_id).name,
      tasks: D.tasks.filter((t) => t.project_id === id).map(enrich).sort((a, b) => stPos(a.status) - stPos(b.status) || a.position - b.position || a.id - b.id)
        .map((t) => ({ ...t, subtasks: D.subtasks.filter((x) => x.task_id === t.id).sort((a, b) => a.position - b.position || a.id - b.id)
          .map(({ id: sid, task_id: tid, title, done, position }) => ({ id: sid, task_id: tid, title, done, position })) })),
      notes: notesOf('project_id', id) };
  }

  function exportMd(id) {
    const p = getProject(id);
    const out = [`# ${p.name}`, '', `- Site: ${p.site_name}`, `- Project no.: ${p.project_no || '-'}`, `- Status: ${p.status}`, `- Start: ${p.start_date || '-'}  Due: ${p.due_date || '-'}`, ''];
    for (const t of p.tasks) {
      out.push(`## [${isOpen(t) ? ' ' : 'x'}] ${t.title}  _(${[(st(t.status) || {}).label || t.status, t.priority, t.due_date ? 'due ' + t.due_date : null].filter(Boolean).join(', ')})_`);
      D.subtasks.filter((s) => s.task_id === t.id).forEach((s) => out.push(`- [${s.done ? 'x' : ' '}] ${s.title}`));
      notesOf('task_id', t.id).reverse().forEach((n) => out.push('', `> **${n.created_at}**`, ...n.body.split('\n').map((l) => '> ' + l)));
      out.push('');
    }
    return out.join('\n');
  }

  function dashboard(siteId) {
    const keys = sts().map((x) => x.key);
    const t0 = today(); const w = soon();
    const EX = ['open', 'overdue', 'due_soon', 'total', 'me', 'other', 'closed'];
    const empty = () => ({ by_status: Object.fromEntries(keys.map((k) => [k, 0])), ...Object.fromEntries(EX.map((k) => [k, 0])) });
    const add = (into, src) => { keys.forEach((k) => { into.by_status[k] += src.by_status[k]; }); EX.forEach((k) => { into[k] += src[k]; }); };
    const totals = empty();
    const sites = D.sites.filter((s) => !s.archived && (siteId == null || s.id === siteId)).sort(bySite).map((s) => {
      const projects = D.projects.filter((p) => p.site_id === s.id && p.status !== 'done').sort(byName).map((p) => {
        const ts = D.tasks.filter((t) => t.project_id === p.id);
        const open = ts.filter(isOpen);
        const mine = ts.filter((t) => grp(t.status) === 'me')
          .sort((a, b) => (!a.due_date - !b.due_date) || (a.due_date || '').localeCompare(b.due_date || '') || (a.status !== 'in_progress') - (b.status !== 'in_progress') || a.position - b.position || a.id - b.id);
        const n = mine[0];
        const row = { id: p.id, site_id: s.id, name: p.name, project_no: p.project_no, status: p.status, due_date: p.due_date, ...empty(),
          next: n ? { project_id: p.id, id: n.id, title: n.title, due_date: n.due_date, status: n.status } : null };
        ts.forEach((t) => { if (t.status in row.by_status) row.by_status[t.status] += 1; });
        row.open = open.length; row.total = ts.length;
        row.overdue = open.filter((t) => t.due_date && t.due_date < t0).length;
        row.due_soon = open.filter((t) => t.due_date && t.due_date <= w).length;
        ['me', 'other', 'closed'].forEach((g) => { row[g] = keys.filter((k) => grp(k) === g).reduce((a, k) => a + row.by_status[k], 0); });
        return row;
      });
      const row = { id: s.id, name: s.name, position: s.position, ...empty(), projects };
      projects.forEach((p) => add(row, p)); add(totals, row);
      return row;
    });
    return { sites, totals, today: t0, due_soon_days: D.settings.due_soon_days, mode: D.settings.dashboard_mode };
  }

  /* ---- calendar + week summary (mirror /api/calendar and /api/week-summary) */
  const isoOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(new Date(s + 'T00:00:00').getTime());
  const weekOf = (iso, ws) => { const d = new Date(iso + 'T00:00:00'); const wd = d.getDay(); d.setDate(d.getDate() - (ws === 'sun' ? wd : (wd + 6) % 7)); return localISO(d); };
  const siteOf = (t) => byId('sites', byId('projects', t.project_id).site_id);
  const cmpCal = (a, b) => a.due_date.localeCompare(b.due_date) || PO[a.priority] - PO[b.priority] || stPos(a.status) - stPos(b.status) || a.id - b.id;

  // site_ids=1,3 -> only those sites; site_ids= (empty) -> no sites; absent -> all sites
  const siteSet = (raw) => {
    if (raw === null) return null;
    const ids = raw.split(',').filter(Boolean).map((x) => (/^\d+$/.test(x) ? +x : err(`bad site_ids: ${raw}`)));
    if (ids.length > 200) err('too many site_ids');
    return new Set(ids);
  };

  function calendar(start, end, siteRaw) {
    if (!isoOk(start) || !isoOk(end) || end < start || (new Date(end) - new Date(start)) / 864e5 > 62) err('range must be 0-62 days');
    const show = D.settings.calendar_show_closed;
    const only = siteSet(siteRaw);
    const tasks = D.tasks.filter((t) => t.due_date && t.due_date >= start && t.due_date <= end && !siteOf(t).archived && (show || isOpen(t))
      && (!only || only.has(siteOf(t).id)));
    return { tasks: tasks.map(enrich).sort(cmpCal), today: today(), show_closed: show, planned: planned(start, end, only) };
  }

  function weekSummary(start, siteRaw) {
    if (start && !isoOk(start)) err(`bad start: ${start}`);
    const only = siteSet(siteRaw);
    const cfg = D.settings; const t0 = today();
    const sel = (cfg.week_statuses || []).filter((k) => st(k));
    const w0 = weekOf(start || t0, cfg.week_start); const w1 = addDays(w0, 6);
    const scope = { any: () => true, week: (t) => t.due_date && t.due_date >= w0 && t.due_date <= w1,
      week_or_none: (t) => !t.due_date || (t.due_date >= w0 && t.due_date <= w1) }[cfg.week_scope] || (() => true);
    const match = (t) => (sel.includes(t.status) && scope(t)) || (cfg.week_overdue && isOpen(t) && t.due_date && t.due_date < t0);
    const site = (t) => siteOf(t); const proj = (t) => byId('projects', t.project_id);
    const tasks = D.tasks.filter((t) => match(t) && !site(t).archived && proj(t).status !== 'done' && (!only || only.has(site(t).id))).map(enrich)
      .sort((a, b) => bySite(site(a), site(b)) || byName(proj(a), proj(b)) || cmpView(a, b) || a.id - b.id);
    const totals = { total: tasks.length, overdue: 0, due_in_week: 0, no_due: 0, by_status: Object.fromEntries(sts().map((x) => [x.key, 0])) };
    const sites = new Map();
    tasks.forEach((t) => {
      const due = t.due_date;
      t.overdue = !!(due && due < t0 && grp(t.status) !== 'closed');
      t.in_week = !!(due && due >= w0 && due <= w1);
      t.reason = sel.includes(t.status) ? 'status' : 'overdue';
      totals.overdue += t.overdue; totals.due_in_week += t.in_week; totals.no_due += !due;
      totals.by_status[t.status] = (totals.by_status[t.status] || 0) + 1;
      if (!sites.has(t.site_id)) sites.set(t.site_id, { id: t.site_id, name: t.site_name, count: 0, overdue: 0, projects: new Map() });
      const s = sites.get(t.site_id);
      if (!s.projects.has(t.project_id)) s.projects.set(t.project_id, { id: t.project_id, name: t.project_name, project_no: t.project_no, count: 0, overdue: 0 });
      [s, s.projects.get(t.project_id)].forEach((o) => { o.count += 1; o.overdue += t.overdue; });
    });
    const bySiteOut = [...sites.values()].map((s) => ({ ...s, projects: [...s.projects.values()] }));
    return { start: w0, end: w1, today: t0, statuses: sel, overdue_rule: !!cfg.week_overdue, scope: cfg.week_scope, week_start: cfg.week_start,
      totals, by_site: bySiteOut, tasks,
      sites: only ? D.sites.filter((x) => only.has(x.id) && !x.archived).sort(bySite).map((x) => ({ id: x.id, name: x.name })) : null };
  }

  function nextAfter(r, last) { // first occurrence that is after `last` (or the first due date itself)
    let d = r.first_due; let guard = 0;
    while (last && d <= last && guard++ < 5000) d = advance(r, d);
    return d;
  }
  function createOccurrence(r, due) {
    if (D.tasks.some((t) => t.recur_id === r.id && t.due_date === due)) return null; // already there
    if (!D.projects.some((p) => p.id === r.project_id)) return null;
    const status = (sts().find((x) => x.grp === 'me') || sts()[0]).key;
    const col = D.tasks.filter((t) => t.project_id === r.project_id && t.status === status).map((t) => t.position);
    const tid = insert('tasks', { project_id: r.project_id, title: fillTitle(r.title, due), status, priority: r.priority, due_date: due,
      tags: r.tags, position: col.length ? Math.min(...col) - 1 : 0, updated_at: nowTs(), done_at: null, recur_id: r.id });
    const tpl = r.template_id ? D.templates.find((x) => x.id === r.template_id) : null;
    (tpl ? tpl.subtasks : []).forEach((x, j) => D.subtasks.push({ id: nextId('subtasks'), task_id: tid, title: x, done: 0, position: j }));
    r.created_count += 1; r.last_due = due;
    return tid;
  }
  function runRepeats() { // create every task whose "appear" day has come; after a long gap only the latest missed one
    const t0 = today(); let made = 0;
    D.recurring.filter((r) => r.active).forEach((r) => {
      const due = []; let guard = 0;
      while ((!r.end_date || r.next_due <= r.end_date) && addDays(r.next_due, -r.lead_days) <= t0 && guard++ < 400) { due.push(r.next_due); r.next_due = advance(r, r.next_due); }
      const past = due.filter((d) => d < t0);
      [...past.slice(-1), ...due.filter((d) => d >= t0)].forEach((d) => { if (createOccurrence(r, d)) made += 1; });
    });
    return made;
  }
  function planned(start, end, only) { // occurrences not created yet, for the calendar
    const out = [];
    D.recurring.filter((r) => r.active).forEach((r) => {
      const p = D.projects.find((x) => x.id === r.project_id); if (!p) return;
      const s = D.sites.find((x) => x.id === p.site_id); if (!s || s.archived || (only && !only.has(s.id))) return;
      let d = r.next_due; let guard = 0;
      while (d <= end && (!r.end_date || d <= r.end_date) && guard++ < 400) {
        if (d >= start) out.push({ rule_id: r.id, title: fillTitle(r.title, d), due_date: d, appears: addDays(d, -r.lead_days), priority: r.priority,
          project_id: p.id, project_name: p.name, project_no: p.project_no, site_id: s.id, site_name: s.name });
        d = advance(r, d);
      }
    });
    return out.sort((a, b) => a.due_date.localeCompare(b.due_date));
  }
  function checkRule(b, partial) {
    const has = (k) => !partial || k in b;
    if (has('title') && !String(b.title || '').trim()) err('title required');
    if (has('project_id') && !D.projects.some((p) => p.id === b.project_id)) err('project not found');
    if (has('every') && !(Number.isInteger(b.every) && b.every >= 1 && b.every <= 99)) err('every must be 1-99');
    if (has('unit') && !['day', 'week', 'month', 'year'].includes(b.unit)) err('unit must be day, week, month or year');
    if (has('first_due') && !isoOk(b.first_due)) err('first due date required');
    if ('lead_days' in b && !(Number.isInteger(b.lead_days) && b.lead_days >= 0 && b.lead_days <= 90)) err('create-before must be 0-90 days');
    if (b.end_date && !isoOk(b.end_date)) err('bad end date');
    if ('priority' in b && !PO.hasOwnProperty(b.priority)) err('bad priority');
    if (b.template_id && !D.templates.some((x) => x.id === b.template_id)) err('unknown template');
  }
  const ruleOut = (r) => { const p = D.projects.find((x) => x.id === r.project_id) || {}; const s = D.sites.find((x) => x.id === p.site_id) || {};
    return { ...r, project_name: p.name, project_no: p.project_no, site_id: s.id, site_name: s.name,
      ended: !!(r.end_date && r.next_due > r.end_date), open_count: D.tasks.filter((t) => t.recur_id === r.id && isOpen(t)).length }; };

  function route(method, path, body) {
    const [p, qs] = path.split('?');
    const params = new URLSearchParams(qs || '');
    const [res, rawId, sub] = p.split('/').filter(Boolean);
    const id = rawId && /^\d+$/.test(rawId) ? +rawId : null;
    body = body || {};

    if (res === 'me') return { ok: true, auth: false };
    if (res === 'login' || res === 'logout') return { ok: true };
    if (res === 'recurring') {
      if (method === 'GET' && !id) { runRepeats(); return D.recurring.map(ruleOut).sort((a, b) => a.next_due.localeCompare(b.next_due) || a.id - b.id); }
      if (method === 'POST' && !id) {
        const { from_task_id: fromTask, ...b } = body;
        b.every = b.every === undefined ? 1 : +b.every; b.lead_days = b.lead_days === undefined ? 7 : +b.lead_days; b.template_id = b.template_id ? +b.template_id : null;
        checkRule(b, false);
        const r = { title: b.title.trim(), project_id: b.project_id, priority: b.priority || 'med', tags: b.tags || '', template_id: b.template_id,
          every: b.every, unit: b.unit, first_due: b.first_due, lead_days: b.lead_days, end_date: b.end_date || null, active: 1, created_count: 0, last_due: null };
        if (fromTask) { const t = byId('tasks', +fromTask); t.recur_id = nextId('recurring'); r.last_due = t.due_date || null; r.created_count = 1; }
        r.next_due = nextAfter(r, r.last_due);
        const rid = insert('recurring', r);
        const made = runRepeats();
        return { id: rid, created: made };
      }
      const r = byId('recurring', id);
      if (method === 'POST' && sub === 'run-next') { // create the next one now, whatever the lead time
        const due = r.next_due; r.next_due = advance(r, due);
        return { id: createOccurrence(r, due), due_date: due };
      }
      if (method === 'PATCH') {
        if ('every' in body) body.every = +body.every; if ('lead_days' in body) body.lead_days = +body.lead_days;
        if ('template_id' in body) body.template_id = body.template_id ? +body.template_id : null;
        checkRule(body, true);
        if ('title' in body) body.title = body.title.trim();
        if ('active' in body) body.active = body.active ? 1 : 0;
        if ('end_date' in body && !body.end_date) body.end_date = null;
        Object.assign(r, body);
        if (['first_due', 'every', 'unit'].some((k) => k in body)) r.next_due = nextAfter(r, r.last_due);
        return { ok: true, created: runRepeats() };
      }
      if (method === 'DELETE') { // tasks already created stay, just unlinked
        D.tasks.filter((t) => t.recur_id === id).forEach((t) => { t.recur_id = null; });
        D.recurring = D.recurring.filter((x) => x.id !== id); return { ok: true };
      }
      return ruleOut(r);
    }
    if (res === 'tree') {
      runRepeats();
      const counts = Object.fromEntries(Object.entries(VIEWS).map(([k, f]) => [k, D.tasks.filter(f).length]));
      const sites = D.sites.filter((s) => !s.archived).sort(bySite)
        .map((s) => ({ ...s, projects: D.projects.filter((x) => x.site_id === s.id).map(projStats).sort((a, b) => (a.status === 'done') - (b.status === 'done') || byName(a, b)) }));
      return { sites, counts, statuses: sts(), settings: D.settings, version: D.version,
        recurring: D.recurring.map((r) => ({ id: r.id, title: r.title, every: r.every, unit: r.unit, first_due: r.first_due, next_due: r.next_due, lead_days: r.lead_days, active: r.active })),
        templates: D.templates.slice().sort((a, b) => a.position - b.position || a.id - b.id).map((t) => ({ id: t.id, name: t.name, count: t.subtasks.length })) };
    }
    if (res === 'dashboard') return dashboard(params.get('site_id') ? +params.get('site_id') : null);
    if (res === 'calendar') return calendar(params.get('start'), params.get('end'), params.get('site_ids'));
    if (res === 'week-summary') return weekSummary(params.get('start'), params.get('site_ids'));
    if (res === 'views') return { tasks: D.tasks.filter(VIEWS[rawId]).map(enrich).sort(cmpView), today: today() };
    if (res === 'search') {
      const q = (params.get('q') || '').trim().toLowerCase();
      if (q.length < 2) return { tasks: [], notes: [] };
      const hit = (s) => String(s || '').toLowerCase().includes(q);
      const subHits = new Set(D.subtasks.filter((s) => hit(s.title)).map((s) => s.task_id));
      return {
        tasks: D.tasks.filter((t) => hit(t.title) || hit(t.tags) || hit(byId('projects', t.project_id).project_no) || subHits.has(t.id)).map(enrich),
        notes: D.notes.filter((n) => hit(n.body)).map((n) => ({ ...n, any_task_id: n.task_id || (n.subtask_id ? (D.subtasks.find((s) => s.id === n.subtask_id) || {}).task_id : null) })),
      };
    }
    if (res === 'export.json') return { sites: D.sites, projects: D.projects, tasks: D.tasks, subtasks: D.subtasks, notes: D.notes, statuses: D.statuses, templates: D.templates, settings: D.settings };

    /* ---- customization */
    if (res === 'settings') {
      if (method === 'PATCH') {
        if ('due_soon_days' in body && !(body.due_soon_days >= 1 && body.due_soon_days <= 90)) err('due_soon_days must be 1-90');
        if ('dashboard_mode' in body && !['simple', 'detailed'].includes(body.dashboard_mode)) err('bad dashboard_mode');
        if ('board_layout' in body && !['grid', 'row'].includes(body.board_layout)) err('bad board_layout');
        if ('dash_collapsed' in body && !Array.isArray(body.dash_collapsed)) err('bad dash_collapsed');
        if ('theme' in body && !['system', 'light', 'dark', 'notebook'].includes(body.theme)) err('bad theme');
        if ('accent' in body && !['teal', 'blue', 'purple', 'pink', 'orange', 'green'].includes(body.accent)) err('bad accent');
        if ('week_start' in body && !['mon', 'sun'].includes(body.week_start)) err('bad week_start');
        if ('week_scope' in body && !['any', 'week', 'week_or_none'].includes(body.week_scope)) err('bad week_scope');
        if ('week_statuses' in body) {
          if (!Array.isArray(body.week_statuses) || body.week_statuses.length > 30 || !body.week_statuses.every((k) => /^[a-z0-9_]{1,30}$/.test(k))) err('week_statuses must be status keys');
          body.week_statuses = [...new Set(body.week_statuses)];
        }
        if ('ui_hidden' in body && (!Array.isArray(body.ui_hidden) || body.ui_hidden.length > 200
          || !body.ui_hidden.every((k) => /^[a-z_]{1,30}\.[a-z_]{1,30}$/.test(k)))) err('bad ui_hidden');
        ['week_overdue', 'calendar_show_closed'].forEach((k) => { if (k in body && typeof body[k] !== 'boolean') err(`bad ${k}`); });
        Object.assign(D.settings, body);
      }
      return clone(D.settings);
    }
    if (res === 'statuses') {
      if (rawId === 'order') {
        const keys = body.keys || [];
        if (keys.length !== D.statuses.length || !D.statuses.every((x) => keys.includes(x.key))) err('keys must list every status exactly once');
        keys.forEach((k, i) => { st(k).position = i; }); return { ok: true };
      }
      if (method === 'GET') return sts().map((x) => ({ ...x, task_count: D.tasks.filter((t) => t.status === x.key).length }));
      if (method === 'POST') {
        const label = (body.label || '').trim(); if (!label) err('label required');
        checkColor(body.color);
        if (D.statuses.length >= 30) err('max 30 statuses');
        const key = slug(label);
        D.statuses.push({ key, label, color: body.color || '#8b96a3', grp: body.grp || 'me', position: Math.max(-1, ...D.statuses.map((x) => x.position)) + 1,
          on_board: body.on_board === false ? 0 : 1, on_dashboard: body.on_dashboard === false ? 0 : 1 });
        return { key };
      }
      const s = st(rawId) || err('status not found');
      if (method === 'PATCH') {
        checkColor(body.color);
        if ('label' in body) { body.label = String(body.label).trim(); if (!body.label) err('label required'); }
        ['on_board', 'on_dashboard'].forEach((k) => { if (k in body) body[k] = body[k] ? 1 : 0; });
        Object.assign(s, body);
        if ('grp' in body) D.tasks.filter((t) => t.status === s.key).forEach((t) => { t.done_at = body.grp === 'closed' ? (t.done_at || today()) : null; });
        return { ok: true };
      }
      if (method === 'DELETE') {
        if (D.statuses.length <= 1) err('you need at least one status');
        const used = D.tasks.filter((t) => t.status === s.key);
        const to = params.get('move_to');
        if (used.length) {
          if (!to || to === s.key || !st(to)) err(`${used.length} task(s) use this status; choose where to move them`);
          used.forEach((t) => { t.status = to; t.updated_at = nowTs(); t.done_at = grp(to) === 'closed' ? today() : null; });
        }
        D.statuses = D.statuses.filter((x) => x.key !== s.key);
        return { ok: true, moved: used.length };
      }
    }
    if (res === 'templates') {
      if (method === 'GET') return D.templates.slice().sort((a, b) => a.position - b.position || a.id - b.id);
      const clean = (a) => (a || []).map((x) => String(x).trim()).filter(Boolean);
      if (method === 'POST') {
        if (!(body.name || '').trim()) err('name required');
        return { id: insert('templates', { name: body.name.trim(), subtasks: clean(body.subtasks), position: D.templates.length }) };
      }
      if (method === 'PATCH') {
        const t = byId('templates', id);
        if ('name' in body) { if (!String(body.name).trim()) err('name required'); t.name = body.name.trim(); }
        if ('subtasks' in body) t.subtasks = clean(body.subtasks);
        return { ok: true };
      }
    }

    if (method === 'DELETE') return del(res, id);

    if (res === 'sites') {
      if (rawId === 'order') {
        const ids = body.ids || [];
        if (ids.length !== D.sites.length || !D.sites.every((x) => ids.includes(x.id))) err('ids must list every site exactly once');
        ids.forEach((sid, i) => { byId('sites', sid).position = i; }); return { ok: true };
      }
      if (method === 'POST') {
        if (!(body.name || '').trim()) err('name required');
        const pos = Math.max(-1, ...D.sites.map((x) => x.position || 0)) + 1;
        return { id: insert('sites', { contact: '', access: '', maint_window: '', cred_ref: '', archived: 0, position: pos, ...body }) };
      }
      const s = byId('sites', id);
      if (method === 'PATCH') { Object.assign(s, body); return { ok: true }; }
      return { ...s, projects: D.projects.filter((x) => x.site_id === id).map(projStats).sort((a, b) => (a.status === 'done') - (b.status === 'done') || byName(a, b)), notes: notesOf('site_id', id) };
    }
    if (res === 'projects') {
      if (sub === 'export.md') return exportMd(id);
      if (method === 'POST') {
        if (!(body.name || '').trim() || !body.site_id) err('name and site_id required');
        byId('sites', body.site_id);
        return { id: insert('projects', { project_no: '', type: 'general', status: 'active', start_date: null, due_date: null, ...body }) };
      }
      if (method === 'PATCH') { Object.assign(byId('projects', id), body); return { ok: true }; }
      return getProject(id);
    }
    if (res === 'tasks') {
      if (method === 'GET' && !rawId) { // all tasks (Group by page); closed=1 also returns closed ones
        const withClosed = params.get('closed') === '1';
        return { tasks: D.tasks.filter((t) => !siteOf(t).archived && (withClosed || isOpen(t))).map(enrich), today: today() };
      }
      if (rawId === 'reorder') {
        if (!st(body.status)) err(`unknown status: ${body.status}`);
        const ids = body.ids || [];
        const tasks = ids.map((i) => D.tasks.find((t) => t.id === i && t.project_id === body.project_id));
        if (tasks.some((t) => !t)) err('task ids do not belong to this project');
        const closed = grp(body.status) === 'closed';
        tasks.forEach((t, i) => {
          if (t.status !== body.status) { t.status = body.status; t.updated_at = nowTs(); t.done_at = closed ? today() : null; }
          t.position = i;
        });
        return { ok: true };
      }
      if (rawId === 'bulk') { // all or nothing, kept in the order given (mirrors POST /api/tasks/bulk)
        const list = body.tasks || [];
        if (!list.length || list.length > 100) err('1 to 100 tasks');
        list.forEach((t, i) => {
          if (!(t.title || '').trim() || !t.project_id) err(`task ${i + 1}: title and project_id required`);
          if (!D.projects.some((p) => p.id === t.project_id)) err(`task ${i + 1}: project not found`);
          if (t.due_date && !isoOk(t.due_date)) err(`task ${i + 1}: bad date: ${t.due_date}`);
          if (t.status && !st(t.status)) err(`task ${i + 1}: unknown status: ${t.status}`);
        });
        return { ids: list.slice().reverse().map((t) => route('POST', '/tasks', t).id).reverse() };
      }
      if (method === 'POST') {
        const { template_id: tplId, ...data } = body;
        if (!(data.title || '').trim() || !data.project_id) err('title and project_id required');
        byId('projects', data.project_id);
        data.status = data.status || (sts().find((x) => x.grp === 'me') || sts()[0]).key;
        if (!st(data.status)) err(`unknown status: ${data.status}`);
        const tpl = tplId ? byId('templates', tplId) : null;
        const col = D.tasks.filter((t) => t.project_id === data.project_id && t.status === data.status).map((t) => t.position);
        const pos = col.length ? Math.min(...col) - 1 : 0;
        const tid = insert('tasks', { priority: 'med', due_date: null, tags: '', position: pos, updated_at: nowTs(), done_at: null, ...data });
        (tpl ? tpl.subtasks : []).forEach((x, j) => D.subtasks.push({ id: nextId('subtasks'), task_id: tid, title: x, done: 0, position: j }));
        return { id: tid };
      }
      const t = byId('tasks', id);
      if (method === 'PATCH') {
        delete body.template_id;
        if ('due_date' in body && body.due_date && !isoOk(body.due_date)) err('bad due_date');
        if ('status' in body) { if (!st(body.status)) err(`unknown status: ${body.status}`); body.done_at = grp(body.status) === 'closed' ? today() : null; }
        Object.assign(t, body, { updated_at: nowTs() }); return { ok: true };
      }
      return { ...enrich(t),
        subtasks: D.subtasks.filter((x) => x.task_id === id).sort((a, b) => a.position - b.position || a.id - b.id).map((x) => ({ ...x, notes: notesOf('subtask_id', x.id) })),
        notes: notesOf('task_id', id) };
    }
    if (res === 'subtasks') {
      if (method === 'POST') {
        if (!(body.title || '').trim()) err('title required');
        byId('tasks', body.task_id);
        const pos = D.subtasks.filter((x) => x.task_id === body.task_id).reduce((m, x) => Math.max(m, x.position), -1) + 1;
        const nid = nextId('subtasks'); D.subtasks.push({ id: nid, done: 0, position: pos, ...body }); return { id: nid };
      }
      if (method === 'PATCH') { const x = byId('subtasks', id); Object.assign(x, body, 'done' in body ? { done: body.done ? 1 : 0 } : {}); return { ok: true }; }
    }
    if (res === 'notes') {
      if (method === 'POST') {
        if (!(body.body || '').trim()) err('body required');
        return { id: insert('notes', { site_id: null, project_id: null, task_id: null, subtask_id: null, ...body }) };
      }
      if (method === 'PATCH') { byId('notes', id).body = body.body; return { ok: true }; }
    }
    err('not found');
  }

  // image attachments live in memory as blob: URLs (the demo viewer allows blob: images)
  const FILES = new Map(); let fileSeq = 0;
  window.TD_FILE_URL = (id) => FILES.get(+id) || '';
  window.TD_MOCK_UPLOAD = async (file) => {
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const sig = (arr) => arr.every((b, i) => head[i] === b);
    const ok = sig([0x89, 0x50, 0x4e, 0x47]) || sig([0xff, 0xd8, 0xff]) || sig([0x47, 0x49, 0x46, 0x38])
      || (sig([0x52, 0x49, 0x46, 0x46]) && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50);
    if (!ok) throw new Error('only PNG, JPEG, GIF or WEBP images are allowed');
    const id = ++fileSeq; FILES.set(id, URL.createObjectURL(file));
    return { id, name: file.name, size: file.size, mime: file.type };
  };

  // demo: two example rules (the seeded "Monthly SIEM health check report (Dec)" becomes part of a monthly rule)
  (function seedRepeats() {
    const rep = D.tasks.find((t) => /Monthly SIEM health check report \(/.test(t.title) && t.due_date && isOpen(t));
    if (rep) {
      const tpl = D.templates.find((x) => /report|health/i.test(x.name));
      route('POST', '/recurring', { title: 'Monthly SIEM health check report ({month})', project_id: rep.project_id, priority: 'low', tags: 'report',
        every: 1, unit: 'month', first_due: rep.due_date, lead_days: 7, template_id: tpl ? tpl.id : null, from_task_id: rep.id });
    }
    const lab = D.projects.find((p) => /lab/i.test(p.name));
    if (lab) {
      const mon = (() => { const d = new Date(today() + 'T00:00:00'); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); return localISO(d); })();
      route('POST', '/recurring', { title: 'Check backups + snapshots ({week})', project_id: lab.id, priority: 'med', tags: 'backup',
        every: 1, unit: 'week', first_due: mon, lead_days: 2 });
    }
  })();

  window.TD_MOCK = async function (method, path, body) {
    await new Promise((r) => setTimeout(r, 30));
    try { const r = route(method, path, body ? clone(body) : body); return typeof r === 'string' ? r : clone(r); }
    catch (e) { if (typeof toast === 'function') toast(e.message, true); throw e; }
  };
})();
