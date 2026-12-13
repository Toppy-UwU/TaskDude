'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Podch and TaskDude contributors
/* TaskDude UI - vanilla JS, no build step. All user data goes through esc() before hitting innerHTML. */

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Fallback only; the real list comes from the server (/api/tree -> statuses) so it lives in ONE place.
// Statuses are customizable (Settings page) and come from the server: {key,label,color,grp,on_board,on_dashboard}
let STATUS_META = [];
const stMeta = (k) => STATUS_META.find((x) => x.key === k) || { key: k, label: k, color: '#8b96a3', grp: 'me' };
const statusOpts = () => STATUS_META.map((x) => [x.key, x.label]);
const isClosed = (st) => stMeta(st).grp === 'closed';
const stLabel = (st) => stMeta(st).label;
const GROUPS = [['me', 'On me (my workload)'], ['other', 'Waiting on others'], ['closed', 'Closed (finished)']];
// colours are user data -> applied via CSSOM (CSP blocks inline style attributes)
function paint(root = document) {
  root.querySelectorAll('[data-st]').forEach((el) => el.style.setProperty('--st', stMeta(el.dataset.st).color));
}
const PRIOS = [['crit', 'Critical'], ['high', 'High'], ['med', 'Medium'], ['low', 'Low']];
const PSTAT = [['active', 'Active'], ['on_hold', 'On hold'], ['done', 'Done']];
const VIEWS = {
  today: ['Today', 'In progress, or due today / earlier', '◉'],
  week: ['This week', 'Due in the next 7 days', '◷'],
  attention: ['Waiting on others', 'Tasks in a "waiting on others" status (Pending, Blocked...)', '⚠'],
  overdue: ['Overdue', 'Past the due date', '⏰'],
};

const S = { tree: null, route: {}, openSubNotes: new Set(), showDone: false, collapsed: new Set() };
try { S.collapsed = new Set(JSON.parse(localStorage.getItem('td_collapsed') || '[]')); } catch (_) { /* storage blocked */ }
S.expanded = new Set();
try { S.expanded = new Set(JSON.parse(localStorage.getItem('td_expanded') || '[]')); } catch (_) { /* storage blocked */ }
const saveExpanded = () => { try { localStorage.setItem('td_expanded', JSON.stringify([...S.expanded].slice(-500))); } catch (_) { /* ignore */ } };
const saveCollapsed = () => { try { localStorage.setItem('td_collapsed', JSON.stringify([...S.collapsed])); } catch (_) { /* ignore */ } };

/* ------------------------------------------------------------------ API */
async function api(method, path, body) {
  if (window.TD_MOCK) return window.TD_MOCK(method, path, body);
  const r = await fetch('/api' + path, {
    method, credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-taskdude': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (r.status === 401 && path !== '/login') { showLogin(); throw new Error('login required'); }
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) {
    const msg = data && data.detail ? (typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail)) : r.statusText;
    toast(msg, true);
    throw new Error(msg);
  }
  return data;
}

/* ------------------------------------------------------------------ helpers */
const todayISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fmtTs = (ts) => { const d = new Date(String(ts).replace(' ', 'T') + 'Z'); return isNaN(d) ? esc(ts) : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); };
const fmtDate = (s) => { if (!s) return ''; const d = new Date(s + 'T00:00:00'); return d.toLocaleDateString([], { day: 'numeric', month: 'short' }); };
const opts = (list, cur) => list.map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`).join('');
const tagList = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
const slug = (s) => String(s).replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 60) || 'export';

const fileUrl = (id) => (window.TD_FILE_URL ? window.TD_FILE_URL(id) : `/api/files/${id}`);
const IMG_RE = /!\[([^\]\n]*)\]\(att:(\d+)\)/g;

// Links: only http(s). The text is escaped before this runs, so a URL can't break out of the href attribute.
const extLink = (url, text) => `<a class="ext" href="${url}" target="_blank" rel="noopener noreferrer nofollow" title="${url}">${text}</a>`;
function trimUrl(u) {
  // drop sentence punctuation / closing quotes after a pasted URL, and a ')' with no '(' (e.g. "(see https://x)")
  for (;;) {
    const m = u.match(/(?:[.,;:!?'\]]|&quot;|&#39;|&gt;|&lt;)$/);
    if (m) { u = u.slice(0, -m[0].length); continue; }
    if (u.endsWith(')') && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length) { u = u.slice(0, -1); continue; }
    return u;
  }
}

function md(src) {
  // tiny safe markdown: ```code blocks```, `inline`, **bold**, links, newlines. Escape first, then format.
  // Finished pieces (images, code, links) are parked as \0N\0 so later rules don't touch them.
  return String(src).replace(/\0/g, '').split('```').map((part, i) => {
    if (i % 2) return `<pre><code>${esc(part.replace(/^[\w-]*\n/, '').replace(/\n$/, ''))}</code></pre>`;
    const keep = [];
    const hold = (html) => `\0${keep.push(html) - 1}\0`;
    return esc(i ? part.replace(/^\n/, '') : part)
      .replace(IMG_RE, (_, alt, id) => hold(`<button type="button" class="att" data-act="view-img" data-src="${esc(fileUrl(id))}" data-name="${alt}" title="Open image"><img src="${esc(fileUrl(id))}" alt="${alt}" loading="lazy"></button>`))
      .replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${c}</code>`))
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)\0]+)\)/g, (_, text, url) => hold(extLink(url, text)))
      .replace(/https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s<\0])+/g, (m) => { const u = trimUrl(m); return u.length > 8 ? hold(extLink(u, u)) + m.slice(u.length) : m; })
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>')
      .replace(/\0(\d+)\0/g, (_, n) => keep[n]);
  }).join('');
}

function dueChip(due, status) {
  if (!due) return '';
  const t = todayISO();
  const cls = isClosed(status) ? '' : due < t ? 'overdue' : due === t ? 'today' : '';
  const label = due === t ? 'Today' : fmtDate(due);
  return `<span class="due ${cls}" title="Due ${esc(due)}">${esc(label)}</span>`;
}

function toast(msg, isErr) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'show' + (isErr ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = ''; }, 2600);
}

async function download(path, filename, type) {
  const data = await api('GET', path);
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  if (MEM) { showText(filename, text); return; } // demo viewer blocks downloads
  const blob = new Blob([typeof data === 'string' ? data : JSON.stringify(data, null, 2)], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

/* ------------------------------------------------------------------ routing */
// Demo build (TD_MOCK) keeps the route in memory: sandboxed viewers don't like #/paths in the URL.
const MEM = !!window.TD_MOCK;
let memHash = '#/dashboard';
const getHash = () => (MEM ? memHash : location.hash);
function setHash(h) { if (MEM) { memHash = h; render(); } else location.hash = h; }

function parseHash() {
  const [path, qs] = getHash().replace(/^#\/?/, '').split('?');
  const p = path.split('/').filter(Boolean);
  const r = { page: p[0] || 'dashboard', id: null, task: null, q: '' };
  let i = 1;
  if (p[i] && p[i] !== 'task') { r.id = +p[i]; i++; }
  if (p[i] === 'task') r.task = +p[i + 1];
  if (qs) r.q = new URLSearchParams(qs).get('q') || '';
  return r;
}
const baseHash = (r = S.route) => '#/' + [r.page, r.id].filter((x) => x != null).join('/') + (r.q ? '?q=' + encodeURIComponent(r.q) : '');
const openTask = (id) => { setHash(baseHash().split('?')[0] + '/task/' + id + (S.route.q ? '?q=' + encodeURIComponent(S.route.q) : '')); };
const closeDrawer = () => { setHash(baseHash()); };

/* ------------------------------------------------------------------ render */
async function loadTree() {
  S.tree = await api('GET', '/tree');
  if (S.tree.statuses) STATUS_META = S.tree.statuses;
  const cfg = S.tree.settings || {};
  const vEl = $('#app-version'); if (vEl && S.tree.version) vEl.textContent = 'v' + S.tree.version;
  if (window.TD_applyTheme) window.TD_applyTheme(cfg.theme || 'system', cfg.accent || 'teal');
  updateThemeIcon();
}

const ACCENTS = [['teal', 'Teal'], ['blue', 'Blue'], ['purple', 'Purple'], ['pink', 'Pink'], ['orange', 'Orange'], ['green', 'Green']];
function updateThemeIcon() {
  const b = $('.theme-toggle'); if (!b) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  b.textContent = dark ? '☀' : '☾';
  b.title = dark ? 'Switch to light theme' : 'Switch to dark theme';
}

function renderSidebar() {
  const sl = $('#settings-link'); if (sl) sl.classList.toggle('active', S.route.page === 'settings');
  const c = S.tree.counts || {};
  VIEWS.week[0] = `Due in ${(S.tree.settings || {}).due_soon_days || 7} days`;
  VIEWS.week[1] = 'Open tasks due soon';
  $('#views').innerHTML = `<a class="nav ${S.route.page === 'dashboard' ? 'active' : ''}" href="#/dashboard"><span class="ico">▦</span>Dashboard</a>`
    + `<a class="nav ${S.route.page === 'calendar' ? 'active' : ''}" href="#/calendar"><span class="ico">▤</span>Calendar</a>`
    + `<a class="nav ${S.route.page === 'group' ? 'active' : ''}" href="#/group"><span class="ico">☷</span>Group by</a>`
    + `<a class="nav ${S.route.page === 'repeat' ? 'active' : ''}" href="#/repeat"><span class="ico">↻</span>Repeating<span class="count">${((S.tree && S.tree.recurring) || []).filter((r) => r.active).length || ''}</span></a>` + Object.entries(VIEWS).map(([k, [label, , ico]]) =>
    `<a class="nav ${S.route.page === k ? 'active' : ''}" href="#/${k}"><span class="ico">${ico}</span>${label}<span class="count ${k === 'overdue' && c[k] ? 'red' : ''}">${c[k] || 0}</span></a>`).join('');
  $('#tree').innerHTML = S.tree.sites.map((s) => {
    const col = S.collapsed.has(s.id);
    const activeSite = S.route.page === 'site' && S.route.id === s.id;
    return `<div class="site">
      <div class="site-row ${activeSite ? 'active' : ''}">
        <button class="caret" data-act="toggle-site" data-id="${s.id}">${col ? '▸' : '▾'}</button>
        <a href="#/site/${s.id}" class="site-name">${esc(s.name)}</a>
      </div>
      ${col ? '' : s.projects.map((p) => `<a class="proj ${S.route.page === 'project' && S.route.id === p.id ? 'active' : ''} ${p.status === 'done' ? 'pdone' : ''}" href="#/project/${p.id}" title="${esc(p.project_no ? p.project_no + ' · ' : '')}${esc(p.name)}">
          <span class="pname">${esc(p.name)}</span>
          ${p.task_stuck ? `<span class="stuck" title="${p.task_stuck} waiting/blocked">⚠${p.task_stuck}</span>` : ''}
          <span class="pcount">${p.task_done}/${p.task_total}</span></a>`).join('')}
    </div>`;
  }).join('') || '<div class="empty sb">No sites yet. Hit + to add one.</div>';
}

function statusSelect(id, st) {
  return `<select class="status-sel" data-st="${esc(st)}" data-change="task-status" data-id="${id}" aria-label="Status">${opts(statusOpts(), st)}</select>`;
}

/* inline subtask dropdown (board cards + list rows on the project page; t.subtasks comes with /projects/:id) */
function subToggle(t) {
  if (!t.subtasks) return t.sub_total ? `<span class="meta" title="Subtasks">☑ ${t.sub_done}/${t.sub_total}</span>` : '';
  const open = S.expanded.has(t.id);
  return `<button class="sub-toggle ${t.sub_total ? '' : 'empty'} ${open ? 'open' : ''}" data-act="toggle-subs" data-id="${t.id}"
    aria-expanded="${open}" title="${open ? 'Hide' : 'Show'} subtasks"><span class="caret">${open ? '▾' : '▸'}</span>☑ ${t.sub_total ? `${t.sub_done}/${t.sub_total}` : 'add'}</button>`;
}

function subsInline(t) {
  if (!t.subtasks || !S.expanded.has(t.id)) return '';
  return `<div class="subs-inline" data-noopen>
    ${t.subtasks.map((st) => `<label class="si ${st.done ? 'done' : ''}"><input type="checkbox" ${st.done ? 'checked' : ''} data-change="sub-done" data-id="${st.id}"><span>${esc(st.title)}</span></label>`).join('')}
    <input class="si-add" data-enter="card-add-sub" data-task="${t.id}" placeholder="+ Add subtask, Enter" maxlength="300" autocomplete="off">
  </div>`;
}

function taskRow(t, showWhere) {
  const tags = tagList(t.tags).map((x) => `<span class="tag">${esc(x)}</span>`).join('');
  return `<div class="trow s-${t.status} ${isClosed(t.status) ? 'closed' : ''} ${S.route.task === t.id ? 'sel' : ''}" data-act="open-task" data-id="${t.id}">
    ${statusSelect(t.id, t.status)}
    <span class="prio p-${t.priority}" title="Priority: ${t.priority}"></span>
    <div class="ttitle"><div class="tt">${t.recur_id ? '<span class="rp-mark" title="Repeating task">🔁</span>' : ''}${esc(t.title)}</div>${showWhere ? `<div class="where">${esc(t.site_name)} › ${esc(t.project_name)}${t.project_no ? ` <span class="pno">${esc(t.project_no)}</span>` : ''}</div>` : ''}</div>
    <div class="tmeta">${tags}
      ${subToggle(t)}
      ${t.note_count ? `<span class="meta" title="Notes">✎ ${t.note_count}</span>` : ''}
      ${dueChip(t.due_date, t.status)}</div>
  </div>${t.subtasks && S.expanded.has(t.id) ? `<div class="row-subs">${subsInline(t)}</div>` : ''}`;
}

function notesBlock(notes, key, id, compact) {
  const list = notes.map((n) => `<div class="note">
      <div class="note-h"><span>${fmtTs(n.created_at)}</span><button class="icon sm" data-act="del-note" data-id="${n.id}" title="Delete note">×</button></div>
      <div class="note-b">${md(n.body)}</div></div>`).join('');
  return `<div class="notes ${compact ? 'compact' : ''}">
    <div class="note-add">
      <textarea rows="${compact ? 2 : 3}" data-ctrl-enter="add-note" data-owner="${key}:${id}" placeholder="Add a note... paste or drop screenshots here. **bold**, \`code\`, \`\`\`blocks\`\`\`, links or [text](url)  (Ctrl+Enter)"></textarea>
      <div class="note-previews"></div>
      <div class="note-btns">
        <label class="btn sm ghost attach" title="Attach image (PNG, JPEG, GIF, WEBP, max 10 MB). You can also paste or drag it into the box.">📎 Image
          <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden data-change="attach-file"></label>
        <button class="btn sm" data-act="add-note" data-owner="${key}:${id}">Add note</button></div>
    </div>
    ${list || (compact ? '' : '<div class="empty">No notes yet.</div>')}
  </div>`;
}

function progress(done, total) {
  // <progress> instead of style="width:x%" because CSP blocks inline styles
  return `<progress class="prog" max="${total || 1}" value="${done}" title="${done}/${total} done"></progress><span class="prog-l">${done}/${total}</span>`;
}

async function renderView(name) {
  const [label, sub] = VIEWS[name];
  const d = await api('GET', `/views/${name}`);
  $('#main').innerHTML = `
    <header class="page-h"><div><h1>${label}</h1><div class="sub">${sub}</div></div><div class="actions">${uiBtn()}</div></header>
    <div class="tlist">${d.tasks.map((t) => taskRow(t, true)).join('') || `<div class="empty big">Nothing here. ${name === 'overdue' ? 'Clean. 🧹' : 'Enjoy it while it lasts.'}</div>`}</div>`;
}

async function renderSearch(q) {
  $('#search').value = q;
  const d = await api('GET', `/search?q=${encodeURIComponent(q)}`);
  $('#main').innerHTML = `
    <header class="page-h"><div><h1>Search</h1><div class="sub">“${esc(q)}”: ${d.tasks.length} tasks, ${d.notes.length} notes</div></div><div class="actions">${uiBtn()}</div></header>
    <div data-ui="tasks"><h2>Tasks</h2><div class="tlist">${d.tasks.map((t) => taskRow(t, true)).join('') || '<div class="empty">No tasks.</div>'}</div></div>
    <div data-ui="notes"><h2>Notes</h2><div class="search-notes">${d.notes.map((n) => {
      const link = n.any_task_id ? `data-act="open-task" data-id="${n.any_task_id}"` : '';
      const href = n.site_id ? `#/site/${n.site_id}` : n.project_id ? `#/project/${n.project_id}` : null;
      const inner = `<div class="note-h"><span>${fmtTs(n.created_at)}</span></div><div class="note-b">${md(n.body)}</div>`;
      // a <div>, not an <a>: a note can now hold its own links, and links can't be nested
      return `<div class="note clickable" ${href ? `data-act="nav" data-href="${href}"` : link}>${inner}</div>`;
    }).join('') || '<div class="empty">No notes.</div>'}</div></div>`;
}

/* ------------------------------------------------------------------ dashboard */
// Every status from STATUS_META gets a count; Overdue is extra (open tasks past due, already inside the status counts).
function statusBar(by, keys) {
  const total = keys.reduce((a, k) => a + (by[k] || 0), 0);
  if (!total) return '<div class="sbar empty"></div>';
  return `<div class="sbar">${keys.filter((k) => by[k]).map((k) =>
    `<i class="seg" data-st="${esc(k)}" data-w="${(by[k] / total) * 100}" title="${esc(stLabel(k))}: ${by[k]}"></i>`).join('')}</div>`;
}

function statusGrid(o) {
  return `<div class="sgrid">${STATUS_META.filter((x) => x.on_dashboard).map((x) => {
    const n = o.by_status[x.key] || 0;
    return `<div class="c ${n ? '' : 'zero'}" data-st="${esc(x.key)}"><b>${n}</b><span>${esc(x.label)}</span></div>`;
  }).join('')}<div class="c c-over ${o.overdue ? '' : 'zero'}"><b>${o.overdue}</b><span>Overdue</span></div></div>`;
}

function dashProject(p) {
  const next = p.next
    ? `<button class="dp-next" data-act="open-next" data-project="${p.id}" data-id="${p.next.id}" title="Open next task">
         <span class="nx-l">Next</span><span class="nx-t">${esc(p.next.title)}</span>${dueChip(p.next.due_date, p.next.status)}</button>`
    : `<div class="dp-next none">${p.open ? 'Nothing on you, waiting on others' : 'No open tasks'}</div>`;
  return `<div class="dproj ${p.overdue ? 'has-over' : ''}" data-act="go" data-href="#/project/${p.id}">
    <div class="dp-head"><a class="dp-name" href="#/project/${p.id}">${esc(p.name)}</a>
      ${p.project_no ? `<span class="badge">${esc(p.project_no)}</span>` : ''}</div>
    ${SIMPLE() ? groupTiles(p) : statusGrid(p)}
    ${SIMPLE()
    ? `<div class="dp-foot"><progress class="prog" max="${p.total || 1}" value="${p.closed}"></progress>
        <span class="dp-due">${p.closed}/${p.total} done${p.due_date ? ' · ends ' + esc(fmtDate(p.due_date)) : ''}</span>
        ${p.overdue ? `<span class="over-chip">${p.overdue} overdue</span>` : ''}</div>`
    : `<div class="dp-foot">${statusBar(p.by_status, STATUS_META.map((x) => x.key))}
        <span class="dp-due">${p.open} open / ${p.total}${p.due_date ? ' · ends ' + esc(fmtDate(p.due_date)) : ''}</span></div>`}
    ${next}
  </div>`;
}

const SIMPLE = () => ((S.tree && S.tree.settings) || {}).dashboard_mode !== 'detailed';
// Simple mode: 2 groups. "On me" = statuses in group me, "Waiting" = group other. Hover shows the per-status split.
function groupTip(o, g) {
  return STATUS_META.filter((x) => x.grp === g && o.by_status[x.key]).map((x) => `${x.label}: ${o.by_status[x.key]}`).join(' · ') || 'none';
}
function groupTiles(o) {
  return `<div class="ggrid">
    <div class="g g-me ${o.me ? '' : 'zero'}" title="${esc(groupTip(o, 'me'))}"><b>${o.me}</b><span>On me</span></div>
    <div class="g g-other ${o.other ? '' : 'zero'}" title="${esc(groupTip(o, 'other'))}"><b>${o.other}</b><span>Waiting on others</span></div>
  </div>`;
}

// Summary tiles. linkable=true only on the overview (the views they link to are global).
function kpiStrip(T, days, { linkable = false, compact = false } = {}) {
  const tile = (cls, n, label, href, title) => (linkable && href
    ? `<a class="kpi ${cls} ${n ? '' : 'zero'}" href="${href}" title="${esc(title || '')}"><b>${n}</b><span>${label}</span></a>`
    : `<div class="kpi ${cls} ${n ? '' : 'zero'}" title="${esc(title || '')}"><b>${n}</b><span>${label}</span></div>`);
  const groups = SIMPLE()
    ? tile('g-me', T.me, 'On me', '#/today', groupTip(T, 'me')) + tile('g-other', T.other, 'Waiting on others', '#/attention', groupTip(T, 'other'))
    : STATUS_META.filter((x) => x.on_dashboard).map((x) => `<div class="kpi ${T.by_status[x.key] ? '' : 'zero'}" data-st="${esc(x.key)}"><b>${T.by_status[x.key] || 0}</b><span>${esc(x.label)}</span></div>`).join('');
  return `<section class="kpis ${compact ? 'compact' : ''}">${groups}
    ${SIMPLE() ? tile('k-week', T.due_soon, `Due in ${days} days`, '#/week') : ''}
    ${tile('k-over', T.overdue, 'Overdue', '#/overdue')}
    ${!linkable ? `<div class="kpi k-done ${T.closed ? '' : 'zero'}" title="Closed tasks / all tasks"><b>${T.closed}<small>/${T.total}</small></b><span>Done</span></div>` : ''}
  </section>`;
}

// Same numbers as the server's dashboard, computed from a project's task list
function projectTotals(tasks, days) {
  const t0 = todayISO();
  const d = new Date(t0 + 'T00:00:00'); d.setDate(d.getDate() + days);
  const soon = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const T = { by_status: Object.fromEntries(STATUS_META.map((x) => [x.key, 0])), me: 0, other: 0, closed: 0, open: 0, overdue: 0, due_soon: 0, total: tasks.length };
  tasks.forEach((t) => {
    const g = stMeta(t.status).grp;
    T.by_status[t.status] = (T.by_status[t.status] || 0) + 1;
    T[g] += 1;
    if (g !== 'closed') {
      T.open += 1;
      if (t.due_date && t.due_date < t0) T.overdue += 1;
      if (t.due_date && t.due_date <= soon) T.due_soon += 1;
    }
  });
  return T;
}

function compactSite(s) {
  return `<div class="dcompact">
    <div class="crow chead"><span>Project</span><span>On me</span><span>Waiting</span><span></span></div>
    ${s.projects.map((p) => `<a class="crow" href="#/project/${p.id}">
      <span class="cname">${esc(p.name)}${p.project_no ? ` <span class="pno">${esc(p.project_no)}</span>` : ''}</span>
      <span class="cn g-me ${p.me ? '' : 'zero'}" title="${esc(groupTip(p, 'me'))}">${p.me}</span>
      <span class="cn g-other ${p.other ? '' : 'zero'}" title="${esc(groupTip(p, 'other'))}">${p.other}</span>
      <span class="cover">${p.overdue ? `${p.overdue} overdue` : ''}</span></a>`).join('') || '<div class="empty">No active projects.</div>'}
  </div>`;
}

function siteCard(s, collapsed) {
  return `<section class="dsite ${s.overdue ? 'has-over' : ''} ${collapsed ? 'collapsed' : ''}" data-id="${s.id}">
    <header class="dsite-h">
      <span class="dsite-handle" title="Drag to reorder sites">⋮⋮</span>
      <button class="icon sm dsite-caret" data-act="toggle-dsite" data-id="${s.id}" aria-expanded="${!collapsed}" title="${collapsed ? 'Expand' : 'Minimize'}">${collapsed ? '▸' : '▾'}</button>
      <a href="#/site/${s.id}">${esc(s.name)}</a>
      <span class="dsite-sum">${s.projects.length} project${s.projects.length === 1 ? '' : 's'} · ${SIMPLE() ? `<b>${s.me}</b> on me · ${s.other} waiting` : `${s.open} open`}${s.overdue ? ` · <b class="red">${s.overdue} overdue</b>` : ''}</span></header>
    ${collapsed ? compactSite(s) : `<div class="dprojs">${s.projects.map(dashProject).join('') || '<div class="empty">No active projects.</div>'}</div>`}
  </section>`;
}

async function renderDashboard() {
  const d = await api('GET', '/dashboard');
  const T = d.totals;
  const openKeys = STATUS_META.filter((x) => x.grp !== 'closed').map((x) => x.key);
  const maxOpen = Math.max(1, ...d.sites.map((s) => s.open));
  const simple = SIMPLE();
  const collapsedSet = new Set((S.tree.settings || {}).dash_collapsed || []);
  const bar = (s) => (simple
    ? `<div class="sbar">${s.me ? `<i class="seg g-me" data-w="${(s.me / s.open) * 100}" title="On me: ${s.me}"></i>` : ''}${s.other ? `<i class="seg g-other" data-w="${(s.other / s.open) * 100}" title="Waiting on others: ${s.other}"></i>` : ''}</div>`
    : statusBar(s.by_status, openKeys));
  $('#main').innerHTML = `
    <header class="page-h"><div><h1>Dashboard</h1>
      <div class="sub">${T.open} open tasks across ${d.sites.length} site${d.sites.length === 1 ? '' : 's'} · ${T.due_soon} due in the next ${d.due_soon_days} days</div></div>
      <div class="actions">${uiBtn()}<button class="btn primary" data-ui="quickadd" data-act="quick-tasks" title="Add several tasks at once, each to its own project ( q )">＋ Quick add tasks</button>
      <div class="segctl" role="group" aria-label="Dashboard detail">
        <button class="${simple ? 'on' : ''}" data-act="dash-mode" data-mode="simple">Simple</button>
        <button class="${simple ? '' : 'on'}" data-act="dash-mode" data-mode="detailed">Detailed</button></div></div></header>
    <div data-ui="kpis">${kpiStrip(T, d.due_soon_days, { linkable: true })}</div>
    <div data-ui="workload"><h2>Workload by site (open tasks)</h2>
    <div class="wl card">${d.sites.map((s) => `
      <a class="wl-row" href="#/site/${s.id}">
        <span class="wl-name">${esc(s.name)}</span>
        <span class="wl-track"><span class="wl-fill" data-w="${(s.open / maxOpen) * 100}">${bar(s)}</span></span>
        <span class="wl-n">${s.open}<small> open</small></span>
        <span class="wl-over ${s.overdue ? '' : 'zero'}">${s.overdue} overdue</span>
      </a>`).join('') || '<div class="empty">No sites yet.</div>'}
      <div class="wl-legend">${simple ? '<span><i class="seg g-me"></i>On me</span><span><i class="seg g-other"></i>Waiting on others</span>'
    : STATUS_META.filter((x) => x.grp !== 'closed').map((x) => `<span data-st="${esc(x.key)}"><i class="seg"></i>${esc(x.label)}</span>`).join('')}</div>
    </div></div>
    <div data-ui="sites"><div class="h2-row"><h2>Sites</h2>
      ${d.sites.length ? `<span class="muted small">Drag ⋮⋮ to reorder</span>
      <button class="link small" data-act="dsite-all" data-open="1">Expand all</button>
      <button class="link small" data-act="dsite-all" data-open="0">Minimize all</button>` : ''}</div>
    <div class="dash-sites" id="dash-sites">${d.sites.map((s) => siteCard(s, collapsedSet.has(s.id))).join('')}</div></div>`;
  if (window.Sortable && $('#dash-sites')) window.Sortable.create($('#dash-sites'), {
    handle: '.dsite-handle', animation: 160, ghostClass: 'drag-ghost',
    onEnd: async (evt) => {
      if (evt.oldIndex === evt.newIndex) return;
      const ids = [...$('#dash-sites').children].map((el) => +el.dataset.id);
      try { await api('POST', '/sites/order', { ids }); toast('Site order saved'); } catch (_) { /* toast */ }
      await refresh();
    },
  });
  // widths via CSSOM (inline style attributes are blocked by the CSP)
  document.querySelectorAll('#main [data-w]').forEach((el) => { el.style.width = el.dataset.w + '%'; });
}

function infoField(s, label, field, hint, ph) {
  return `<label class="ifield"><span>${label}</span>
    <input value="${esc(s[field])}" placeholder="${esc(ph || '')}" data-change="field" data-kind="sites" data-id="${s.id}" data-field="${field}">
    ${hint ? `<small>${hint}</small>` : ''}</label>`;
}

async function renderSite(id) {
  const [s, dash] = await Promise.all([api('GET', `/sites/${id}`), api('GET', `/dashboard?site_id=${id}`)]);
  const ds = dash.sites[0] || { projects: [], by_status: {}, me: 0, other: 0, closed: 0, open: 0, overdue: 0, due_soon: 0, total: 0 };
  const closedProjects = s.projects.filter((p) => p.status === 'done');
  $('#main').innerHTML = `
    <header class="page-h">
      <div class="grow"><div class="crumbs">Site</div>
        <input class="h1-input" value="${esc(s.name)}" data-change="field" data-kind="sites" data-id="${id}" data-field="name" aria-label="Site name"></div>
      <div class="actions">${uiBtn()}<button class="btn primary" data-act="new-project" data-site="${id}">+ New project</button>
        <button class="btn ghost danger" data-act="del-site" data-id="${id}">Delete</button></div>
    </header>
    <section class="card info-grid" data-ui="info">
      ${infoField(s, 'Contact', 'contact', '', 'Name, role, phone')}
      ${infoField(s, 'Access method', 'access', '', 'VPN, jump host, on-site...')}
      ${infoField(s, 'Maintenance window', 'maint_window', '', 'e.g. Sat 22:00-02:00')}
      ${infoField(s, 'Credential reference', 'cred_ref', '🔒 Pointer to your vault entry only. Never paste passwords here.', 'vault: customer/admin')}
    </section>
    <div data-ui="summary"><h2>Summary</h2>
    ${kpiStrip(ds, dash.due_soon_days)}</div>
    <div data-ui="projects"><h2>Projects</h2>
    <div class="dprojs site-projs">${ds.projects.map(dashProject).join('')}
      <button class="pcard add" data-act="new-project" data-site="${id}">+ New project</button></div></div>
    ${closedProjects.length ? `<div data-ui="closed"><h2>Closed projects</h2>
    <div class="proj-grid">${closedProjects.map((p) => `
      <a class="pcard ${p.status}" href="#/project/${p.id}">
        <div class="pc-top"><span class="badge">${esc(p.project_no || 'no project no.')}</span><span class="pstat ${p.status}">${esc((PSTAT.find((x) => x[0] === p.status) || [, p.status])[1])}</span></div>
        <div class="pc-name">${esc(p.name)}</div>
        <div class="pc-prog">${progress(p.task_done, p.task_total)}</div>
        <div class="pc-due">${p.task_open} open${p.due_date ? ' · ends ' + esc(fmtDate(p.due_date)) : ''}</div>
      </a>`).join('')}
    </div></div>` : ''}
    <div data-ui="notes"><h2>Site notes</h2>${notesBlock(s.notes, 'site_id', id)}</div>`;
}

function projectView(id) {
  try { const v = localStorage.getItem('td_view_' + id); if (v === 'board' || v === 'list') return v; } catch (_) { /* ignore */ }
  return (S.tree.settings || {}).default_project_view || 'board';
}

function tplSelect(id) {
  const tpls = S.tree.templates || [];
  return `<select id="${id}" class="qa-tpl" aria-label="Checklist template" title="Pre-fill subtasks from a checklist template">
    <option value="">No checklist</option>${tpls.map((t) => `<option value="${t.id}">${esc(t.name)} (${t.count})</option>`).join('')}</select>`;
}

function boardCard(t) {
  const tags = tagList(t.tags).map((x) => `<span class="tag">${esc(x)}</span>`).join('');
  return `<div class="bcard ${S.route.task === t.id ? 'sel' : ''} ${isClosed(t.status) ? 'closed' : ''}" data-act="open-task" data-id="${t.id}">
    <div class="bc-top"><span class="prio p-${t.priority}" title="Priority: ${t.priority}"></span><span class="bc-title">${t.recur_id ? '<span class="rp-mark" title="Repeating task">🔁</span>' : ''}${esc(t.title)}</span></div>
    ${tags ? `<div class="bc-tags">${tags}</div>` : ''}
    <div class="bc-meta">
      ${subToggle(t)}
      ${t.note_count ? `<span class="meta" title="Notes">✎ ${t.note_count}</span>` : ''}
      <span class="grow"></span>${dueChip(t.due_date, t.status)}</div>
    ${subsInline(t)}
  </div>`;
}

function expandAllBtn(p) {
  const ids = p.tasks.filter((t) => t.sub_total).map((t) => t.id);
  if (!ids.length) return '';
  const all = ids.every((i) => S.expanded.has(i));
  return `<button class="btn sm" data-act="expand-all" data-ids="${ids.join(',')}" data-open="${all ? 0 : 1}">${all ? '▾ Collapse subtasks' : '▸ Expand subtasks'}</button>`;
}

function renderBoard(p) {
  const layout = ((S.tree && S.tree.settings) || {}).board_layout === 'row' ? 'row' : 'grid';
  const cols = STATUS_META.filter((x) => x.on_board);
  const hidden = STATUS_META.filter((x) => !x.on_board).map((x) => ({ ...x, n: p.tasks.filter((t) => t.status === x.key).length }));
  const orphan = p.tasks.filter((t) => !STATUS_META.some((x) => x.key === t.status));
  return `
    <div class="board-tools" data-ui="tools">
      <div class="col-picker">
        <button class="btn sm" data-act="toggle-colpicker" aria-expanded="${S.colPicker ? 'true' : 'false'}">Columns ▾</button>
        ${S.colPicker ? `<div class="col-menu">${STATUS_META.map((x) => `
          <label class="chk" data-st="${esc(x.key)}"><input type="checkbox" ${x.on_board ? 'checked' : ''} data-change="col-toggle" data-key="${esc(x.key)}">
            <span class="dot"></span>${esc(x.label)}</label>`).join('')}
          <a class="link small" href="#/settings">Edit statuses…</a></div>` : ''}
      </div>
      ${expandAllBtn(p)}
      <div class="segctl" role="group" aria-label="Board layout">
        <button class="${layout === 'grid' ? 'on' : ''}" data-act="board-layout" data-layout="grid" title="Columns wrap onto multiple rows">⊞ Grid</button>
        <button class="${layout === 'row' ? 'on' : ''}" data-act="board-layout" data-layout="row" title="All columns in one row (scroll sideways)">⇆ Row</button></div>
      <span class="muted small">Drag cards between columns to change status, or up/down to reorder.</span>
    </div>
    <div class="board ${layout}" id="board" data-ui="tasks">${cols.map((c) => {
      const ts = p.tasks.filter((t) => t.status === c.key);
      return `<section class="bcol" data-st="${esc(c.key)}">
        <header class="bcol-h"><span class="dot"></span><span class="bcol-t">${esc(c.label)}</span><span class="bcol-n">${ts.length}</span>
          <button class="icon sm" data-act="col-add" data-status="${esc(c.key)}" title="Add a task to ${esc(c.label)}">+</button></header>
        ${S.colAdd === c.key ? `<div class="bcol-add"><input data-enter="col-add-task" data-status="${esc(c.key)}" data-project="${p.id}" placeholder="Task title, Enter" autocomplete="off"></div>` : ''}
        <div class="bcards" data-status="${esc(c.key)}">${ts.map(boardCard).join('')}</div>
      </section>`;
    }).join('') || '<div class="empty">No columns selected. Use “Columns” to pick statuses.</div>'}</div>
    ${hidden.length || orphan.length ? `<div class="board-hidden">Hidden: ${hidden.map((x) => `<span data-st="${esc(x.key)}"><span class="dot"></span>${esc(x.label)} (${x.n})</span>`).join('')}
      ${orphan.length ? `<span>Unknown status (${orphan.length})</span>` : ''}</div>` : ''}`;
}

function initBoard(pid) {
  if (!window.Sortable) return;
  document.querySelectorAll('#board .bcards').forEach((el) => window.Sortable.create(el, {
    group: 'tasks', animation: 160, delay: 150, delayOnTouchOnly: true, emptyInsertThreshold: 24,
    ghostClass: 'drag-ghost', chosenClass: 'drag-chosen', dragClass: 'drag-drag',
    filter: '.subs-inline, .sub-toggle', preventOnFilter: false,
    onEnd: async (evt) => {
      if (evt.to === evt.from && evt.oldIndex === evt.newIndex) return;
      const ids = [...evt.to.children].map((c) => +c.dataset.id).filter(Boolean);
      try {
        await api('POST', '/tasks/reorder', { project_id: pid, status: evt.to.dataset.status, ids });
        toast(evt.to === evt.from ? 'Reordered' : `→ ${stLabel(evt.to.dataset.status)}`);
      } catch (_) { /* toast shown */ }
      await refresh();
    },
  }));
}

async function renderProject(id) {
  const p = await api('GET', `/projects/${id}`);
  const open = p.tasks.filter((t) => !isClosed(t.status));
  const done = p.tasks.filter((t) => isClosed(t.status));
  const view = projectView(id);
  const scroll = $('#board') ? $('#board').scrollLeft : 0;
  $('#main').innerHTML = `
    <header class="page-h">
      <div class="grow"><div class="crumbs"><a href="#/site/${p.site_id}">${esc(p.site_name)}</a> ›</div>
        <input class="h1-input" value="${esc(p.name)}" data-change="field" data-kind="projects" data-id="${id}" data-field="name" aria-label="Project name"></div>
      <div class="actions">${uiBtn()}
        <div class="segctl" role="group" aria-label="View">
          <button class="${view === 'board' ? 'on' : ''}" data-act="set-view" data-view="board" data-id="${id}">▥ Board</button>
          <button class="${view === 'list' ? 'on' : ''}" data-act="set-view" data-view="list" data-id="${id}">☰ List</button></div>
        <button class="btn" data-act="export-md" data-id="${id}" data-name="${esc(p.name)}">Export .md</button>
        <button class="btn ghost danger" data-act="del-project" data-id="${id}">Delete</button></div>
    </header>
    <section class="meta-row" data-ui="details">
      <label>Project no. <input value="${esc(p.project_no)}" placeholder="PRJ-..." data-change="field" data-kind="projects" data-id="${id}" data-field="project_no"></label>
      <label>Status <select data-change="field" data-kind="projects" data-id="${id}" data-field="status">${opts(PSTAT, p.status)}</select></label>
      <label>Start <input type="date" value="${esc(p.start_date || '')}" data-change="field" data-kind="projects" data-id="${id}" data-field="start_date"></label>
      <label>Due <input type="date" value="${esc(p.due_date || '')}" data-change="field" data-kind="projects" data-id="${id}" data-field="due_date"></label>
      <div class="meta-prog">${progress(done.length, p.tasks.length)}</div>
    </section>
    <div data-ui="kpis">${kpiStrip(projectTotals(p.tasks, (S.tree.settings || {}).due_soon_days || 7), (S.tree.settings || {}).due_soon_days || 7, { compact: true })}</div>
    <div class="qa-row" data-ui="add">
      <input id="quick-add" class="quick-add" data-enter="add-task" data-project="${id}" placeholder="+ Add a task and hit Enter   ( n )" autocomplete="off">
      ${tplSelect('qa-tpl')}
    </div>
    ${view === 'board' ? renderBoard(p) : `
      <div class="board-tools" data-ui="tools">${expandAllBtn(p)}</div>
      <div data-ui="tasks"><div class="tlist">${open.map((t) => taskRow(t, false)).join('') || '<div class="empty">No open tasks.</div>'}</div>
      ${done.length ? `<button class="link done-toggle" data-act="toggle-done">${S.showDone ? '▾' : '▸'} Closed (${done.length})</button>
        ${S.showDone ? `<div class="tlist done-list">${done.map((t) => taskRow(t, false)).join('')}</div>` : ''}` : ''}</div>`}
    <div data-ui="notes"><h2>Project notes</h2>${notesBlock(p.notes, 'project_id', id)}</div>`;
  if (view === 'board') {
    initBoard(id);
    if ($('#board')) $('#board').scrollLeft = scroll;
    const ca = $('.bcol-add input'); if (ca) ca.focus();
  }
}

/* ------------------------------------------------------------------ calendar + week summary */
// Dates are handled as local 'YYYY-MM-DD' strings so time zones never shift a due date.
const pad2 = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const parseISO = (s) => new Date(s + 'T00:00:00');
const addDays = (s, n) => { const d = parseISO(s); d.setDate(d.getDate() + n); return isoOf(d); };
const weekStartOf = (s, ws) => { const d = parseISO(s); const wd = d.getDay(); d.setDate(d.getDate() - (ws === 'sun' ? wd : (wd + 6) % 7)); return isoOf(d); };
const dayNames = (ws) => { const n = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']; return ws === 'sun' ? n : [...n.slice(1), n[0]]; };
const fmtDay = (s, o) => parseISO(s).toLocaleDateString([], o);
const rangeLabel = (a, b) => `${fmtDay(a, { day: 'numeric', month: 'short' })} – ${fmtDay(b, { day: 'numeric', month: 'short', year: 'numeric' })}`;
const SCOPES = [['any', 'Any due date (or none)'], ['week', 'Due this week only'], ['week_or_none', 'Due this week, or no due date']];

S.cal = { mode: 'month', anchor: todayISO(), off: new Set(), menu: false }; // off = sites left out (new sites are in by default)
try {
  if (localStorage.getItem('td_cal_mode') === 'week') S.cal.mode = 'week';
  S.cal.off = new Set(JSON.parse(localStorage.getItem('td_cal_sites_off') || '[]').map(Number));
} catch (_) { /* ignore */ }
const saveCalSites = () => { try { localStorage.setItem('td_cal_sites_off', JSON.stringify([...S.cal.off])); } catch (_) { /* ignore */ } };

function calChip(t, today, week) {
  if (t.planned) { // a repeating task that isn't created yet
    const where = `${t.site_name} › ${t.project_name}`;
    return `<div class="cal-chip planned" data-act="repeat-edit" data-id="${t.rule_id}" title="${esc(t.title)}\n${esc(where)}\nPlanned: appears ${esc(fmtDate(t.appears))}">
      <span class="cc-top"><span class="rp-mark">🔁</span><span class="cc-t">${esc(t.title)}</span></span>
      ${week ? `<span class="cc-w">${esc(where)}</span><span class="cc-st">Planned · appears ${esc(fmtDate(t.appears))}</span>` : ''}</div>`;
  }
  const over = !isClosed(t.status) && t.due_date < today;
  const where = `${t.site_name} › ${t.project_name}${t.project_no ? ' · ' + t.project_no : ''}`;
  return `<div class="cal-chip ${isClosed(t.status) ? 'closed' : ''} ${over ? 'overdue' : ''}" data-act="open-task" data-id="${t.id}" data-st="${esc(t.status)}"
      title="${esc(t.title)}\n${esc(where)}\n${esc(stLabel(t.status))}${over ? ' · overdue' : ''}">
    <span class="cc-top"><span class="prio p-${t.priority}"></span><span class="cc-t">${esc(t.title)}</span></span>
    ${week ? `<span class="cc-w">${esc(where)}</span><span class="cc-st">${esc(stLabel(t.status))}</span>` : ''}</div>`;
}

// Week summary report: one row per task, | Site | Project | No. | Task | Status |
const sitesLabel = (d) => (d.sites ? (d.sites.length ? d.sites.map((x) => x.name).join(', ') : 'no sites') : '');
const statusCell = (t) => stLabel(t.status) + (t.overdue ? ' (overdue)' : '');
function weekReport(d) {
  const T = d.totals;
  const parts = Object.entries(T.by_status).filter(([, n]) => n).map(([k, n]) => `${stLabel(k)} ${n}`);
  const rule = [d.statuses.map(stLabel).join(', '), d.overdue_rule ? 'overdue open tasks' : ''].filter(Boolean).join(' + ');
  const title = `Workload, week of ${rangeLabel(d.start, d.end)}${d.sites ? ` · Sites: ${sitesLabel(d)}` : ''}`;
  const lines = [`Total: ${T.total} task${T.total === 1 ? '' : 's'} to handle · Overdue: ${T.overdue} · Due this week: ${T.due_in_week}${T.no_due ? ` · No due date: ${T.no_due}` : ''}`,
    parts.length ? `By status: ${parts.join(' · ')}` : '', d.filterLabel ? `Filter: ${d.filterLabel}` : ''].filter(Boolean);
  const cols = ['Site', 'Project', 'No.', 'Task', 'Status'];
  const cells = d.tasks.map((t) => [t.site_name, t.project_name, t.project_no || '-', t.title, statusCell(t)]);
  const pipe = (r) => `| ${r.map((c) => String(c).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')).join(' | ')} |`;
  const foot = `Counted: ${rule || 'nothing (pick statuses in Settings)'}.`;
  const text = [title, '', ...lines, '', pipe(cols), pipe(cols.map(() => '---')), ...cells.map(pipe), '', foot].join('\n');
  // inline styles are fine here: this HTML only goes to the clipboard (email / Teams), never into the page
  const td = 'border:1px solid #c9ced6;padding:4px 8px;text-align:left;vertical-align:top';
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px"><p><b>${esc(title)}</b></p>${lines.map((l) => `<p style="margin:2px 0">${esc(l)}</p>`).join('')}
    <table style="border-collapse:collapse;margin-top:8px"><thead><tr>${cols.map((c) => `<th style="${td};background:#eef1f5">${c}</th>`).join('')}</tr></thead>
    <tbody>${cells.map((r) => `<tr>${r.map((c, i) => `<td style="${td}${i === 2 ? ';white-space:nowrap' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p style="color:#667085;font-size:12px">${esc(foot)}</p></div>`;
  return { title, text, html };
}

function weekTable(d) {
  // site / project cells span their rows (the API returns tasks sorted by site, then project)
  const span = (key) => { const n = {}; d.tasks.forEach((t) => { n[key(t)] = (n[key(t)] || 0) + 1; }); return n; };
  const nSite = span((t) => t.site_id); const nProj = span((t) => t.project_id);
  let lastS = null; let lastP = null;
  const rows = d.tasks.map((t) => {
    const sCell = t.site_id !== lastS ? `<td class="c-site" rowspan="${nSite[t.site_id]}"><a href="#/site/${t.site_id}">${esc(t.site_name)}</a></td>` : '';
    const pCell = t.project_id !== lastP || sCell ? `<td class="c-proj" rowspan="${nProj[t.project_id]}"><a href="#/project/${t.project_id}">${esc(t.project_name)}</a></td>
      <td class="c-no" rowspan="${nProj[t.project_id]}">${esc(t.project_no || '-')}</td>` : '';
    lastS = t.site_id; lastP = t.project_id;
    return `<tr class="${t.overdue ? 'over' : ''}">${sCell}${pCell}
      <td class="c-task" data-act="open-task" data-id="${t.id}"><span class="prio p-${t.priority}"></span>${esc(t.title)}${t.due_date ? ` <span class="c-due">${esc(fmtDate(t.due_date))}</span>` : ''}</td>
      <td class="c-st" data-act="open-task" data-id="${t.id}"><span class="st-pill" data-st="${esc(t.status)}">${esc(stLabel(t.status))}</span>${t.overdue ? '<span class="c-over">overdue</span>' : ''}</td></tr>`;
  }).join('');
  return `<div class="card ws-table-wrap"><table class="ws-table"><thead><tr><th>Site</th><th>Project</th><th>No.</th><th>Task</th><th>Status</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

/* ---- filter for the "Tasks this week" table (client side; Copy for manager uses it too) */
// projects / statuses: null = all, otherwise the keys ticked ([] = none ticked)
const WSF0 = () => ({ q: '', projects: null, statuses: null, flag: '' });
S.wsf = WSF0();
const WS_FLAGS = [['', 'All'], ['overdue', 'Overdue'], ['week', 'Due this week'], ['nodue', 'No due date']];
const WS_PICKS = [['projects', 'Project', 'Projects'], ['statuses', 'Status', 'Statuses']];
const wsFilterOn = () => !!(S.wsf.q.trim() || S.wsf.projects || S.wsf.statuses || S.wsf.flag);
function wsOpts(d) { // what you can pick from: only projects / statuses that appear in this week's table
  const projects = [...new Map(d.tasks.map((t) => [String(t.project_id), t])).values()]
    .map((t) => ({ key: String(t.project_id), label: `${t.site_name} › ${t.project_name}`, short: t.project_name }));
  const statuses = [...new Set(d.tasks.map((t) => t.status))].sort((a, b) => STATUS_META.findIndex((x) => x.key === a) - STATUS_META.findIndex((x) => x.key === b))
    .map((k) => ({ key: k, label: stLabel(k), short: stLabel(k) }));
  return { projects, statuses };
}
function wsFiltered(d) {
  const f = S.wsf; const q = f.q.trim().toLowerCase();
  return d.tasks.filter((t) => (!f.projects || f.projects.includes(String(t.project_id))) && (!f.statuses || f.statuses.includes(t.status))
    && (!f.flag || (f.flag === 'overdue' ? t.overdue : f.flag === 'week' ? t.in_week : !t.due_date))
    && (!q || [t.title, t.project_name, t.project_no, t.site_name, t.tags].some((x) => String(x || '').toLowerCase().includes(q))));
}
const wsNames = (opts, keys) => keys.map((k) => (opts.find((o) => o.key === k) || { short: k }).short);
function wsPickText(kind, d) { // text on the dropdown button
  const o = wsOpts(d)[kind]; const v = S.wsf[kind]; const name = WS_PICKS.find((x) => x[0] === kind)[1];
  return `${name}: ${!v ? 'All' : !v.length ? 'None' : v.length === 1 ? wsNames(o, v)[0] : `${v.length} of ${o.length}`}`;
}
function wsFilterLabel(d) {
  const f = S.wsf; const o = wsOpts(d); const out = [];
  if (f.q.trim()) out.push(`“${f.q.trim()}”`);
  WS_PICKS.forEach(([k, one, many]) => {
    const v = f[k]; if (!v) return;
    out.push(!v.length ? `no ${one.toLowerCase()}` : v.length > 3 ? `${v.length} ${many.toLowerCase()}` : wsNames(o[k], v).join(', '));
  });
  if (f.flag) out.push(WS_FLAGS.find((x) => x[0] === f.flag)[1]);
  return out.join(' · ');
}
function wsView(d) { // the summary as the filter leaves it, totals recounted (for the report)
  if (!wsFilterOn()) return d;
  const tasks = wsFiltered(d);
  const by = {}; tasks.forEach((t) => { by[t.status] = (by[t.status] || 0) + 1; });
  return { ...d, tasks, filterLabel: wsFilterLabel(d), totals: { total: tasks.length, overdue: tasks.filter((t) => t.overdue).length,
    due_in_week: tasks.filter((t) => t.in_week).length, no_due: tasks.filter((t) => !t.due_date).length, by_status: by } };
}
function wsPick(kind, d) { // tick-box dropdown, same look as the Sites picker
  const o = wsOpts(d)[kind]; const v = S.wsf[kind]; const many = WS_PICKS.find((x) => x[0] === kind)[2];
  return `<div class="ui-pick wsf-pick" data-wsf-kind="${kind}">
    <button class="btn sm ${v ? 'on' : ''}" data-act="ui-menu" aria-expanded="false" aria-label="Choose ${many.toLowerCase()}"><span class="wsf-pl">${esc(wsPickText(kind, d))}</span> ▾</button>
    <div class="ui-menu" hidden><div class="ui-menu-h">${many} to show</div>
      ${o.map((x) => `<div class="wsf-opt"><label class="chk"><input type="checkbox" data-wsf-pick="${kind}" value="${esc(x.key)}" ${!v || v.includes(x.key) ? 'checked' : ''}>${kind === 'statuses' ? `<span class="st-pill" data-st="${esc(x.key)}">${esc(x.label)}</span>` : esc(x.label)}</label>
        <button class="link small wsf-only" data-act="wsf-only" data-kind="${kind}" data-key="${esc(x.key)}" title="Show only this one">only</button></div>`).join('')}
      <div class="pick-all"><button class="link small" data-act="wsf-all" data-kind="${kind}" data-on="1">All</button><button class="link small" data-act="wsf-all" data-kind="${kind}" data-on="0">None</button></div>
    </div></div>`;
}
function wsFilterBar(d) {
  const f = S.wsf; const o = wsOpts(d);
  WS_PICKS.forEach(([k]) => { // another week: drop picks that are not in it any more
    if (!f[k] || !f[k].length) return;
    const keys = o[k].map((x) => x.key); const kept = f[k].filter((x) => keys.includes(x));
    f[k] = !kept.length || kept.length === keys.length ? null : kept;
  });
  const n = { overdue: d.tasks.filter((t) => t.overdue).length, week: d.tasks.filter((t) => t.in_week).length, nodue: d.tasks.filter((t) => !t.due_date).length };
  return `<div class="ws-filter" id="ws-filter" data-ui="wsfilter">
    <input type="search" class="wsf-q" data-wsf="q" value="${esc(f.q)}" placeholder="Filter: task, project, No., tag…" aria-label="Filter tasks" autocomplete="off">
    ${wsPick('projects', d)}${wsPick('statuses', d)}
    <div class="segctl wsf-flags" role="group" aria-label="Show">${WS_FLAGS.map(([k, l]) => `<button class="${f.flag === k ? 'on' : ''}" data-act="wsf-flag" data-key="${k}">${l}${k ? ` <span class="wsf-n">${n[k]}</span>` : ''}</button>`).join('')}</div>
    <span class="wsf-count muted small" id="ws-count"></span>
    <button class="link small" data-act="wsf-clear" id="wsf-clear" ${wsFilterOn() ? '' : 'hidden'}>Clear filter</button>
  </div>`;
}
function renderWsTable() { // only the table + counts, so typing in the filter keeps focus
  const d = S.weekSum; const area = $('#ws-table-area'); if (!d || !area) return;
  const rows = wsFiltered(d); const on = wsFilterOn();
  area.innerHTML = rows.length ? weekTable({ ...d, tasks: rows })
    : '<div class="empty">No tasks match this filter. <button class="link" data-act="wsf-clear">Clear filter</button></div>';
  $('#ws-count').textContent = on ? `Showing ${rows.length} of ${d.tasks.length}` : `${d.tasks.length} task${d.tasks.length === 1 ? '' : 's'}`;
  $('#wsf-clear').hidden = !on;
  document.querySelectorAll('#ws-filter [data-act="wsf-flag"]').forEach((b) => b.classList.toggle('on', b.dataset.key === S.wsf.flag));
  document.querySelectorAll('#ws-filter .wsf-pick').forEach((p) => { // button text + ticks follow S.wsf (tiles / Clear change it too)
    const k = p.dataset.wsfKind; const v = S.wsf[k];
    $('.wsf-pl', p).textContent = wsPickText(k, d); $('[data-act="ui-menu"]', p).classList.toggle('on', !!v);
    p.querySelectorAll('input[data-wsf-pick]').forEach((c) => { c.checked = !v || v.includes(c.value); });
  });
  const q = $('#ws-filter [data-wsf="q"]'); if (q && q.value !== S.wsf.q) q.value = S.wsf.q;
  document.querySelectorAll('#main .kpis [data-wsf-tile]').forEach((k) => {
    const [kind, val] = k.dataset.wsfTile.split(':');
    const st = S.wsf.statuses;
    k.classList.toggle('picked', kind === 'flag' ? S.wsf.flag === val : kind === 'status' ? !!st && st.length === 1 && st[0] === val : !on);
  });
  const copy = $('[data-act="week-copy"]'); if (copy) copy.textContent = on ? '📋 Copy filtered for manager' : '📋 Copy for manager';
  paint(area);
}

function weekSummary(d) {
  const T = d.totals;
  const sel = new Set(d.statuses);
  const tile = (cls, n, label, title, wsf) => `<div class="kpi ${cls} ${n ? '' : 'zero'} wsf-tile" data-act="wsf-tile" data-wsf-tile="${wsf}" title="${esc(title || '')} (click to filter the table)"><b>${n}</b><span>${label}</span></div>`;
  return `
    <div class="h2-row"><h2>Week summary · ${esc(rangeLabel(d.start, d.end))}${d.sites ? ` · ${esc(sitesLabel(d))}` : ''}</h2>
      <button class="btn sm primary" data-act="week-copy" title="Plain-text summary you can paste into chat or email">📋 Copy for manager</button></div>
    <section class="card ws-rules" data-ui="wsrules">
      <span class="lbl">Count</span>
      ${STATUS_META.filter((x) => x.grp !== 'closed').map((x) => `<button class="pill ${sel.has(x.key) ? 'on' : ''}" data-st="${esc(x.key)}" data-act="week-st" data-key="${esc(x.key)}" aria-pressed="${sel.has(x.key)}"><span class="dot"></span>${esc(x.label)}</button>`).join('')}
      <button class="pill p-over ${d.overdue_rule ? 'on' : ''}" data-act="week-over" aria-pressed="${d.overdue_rule}" title="Any open task past its due date, whatever its status">⏰ + Overdue</button>
      <label class="ws-scope">due <select data-change="setting" data-field="week_scope" aria-label="Which due dates count">${opts(SCOPES, d.scope)}</select></label>
      <a class="link small" href="#/settings">More in Settings…</a>
    </section>
    <section class="kpis" data-ui="wskpis">
      ${tile('k-total', T.total, 'To handle', 'Tasks matching the rules above, for this week', 'all:')}
      ${tile('k-over', T.overdue, 'Overdue', 'Open and past the due date', 'flag:overdue')}
      ${tile('k-week', T.due_in_week, 'Due this week', 'Due between the first and last day of this week', 'flag:week')}
      ${tile('', T.no_due, 'No due date', 'Tasks without a due date', 'flag:nodue')}
      ${Object.entries(T.by_status).filter(([, n]) => n).map(([k, n]) => `<div class="kpi wsf-tile" data-st="${esc(k)}" data-act="wsf-tile" data-wsf-tile="status:${esc(k)}" title="Click to filter the table"><b>${n}</b><span>${esc(stLabel(k))}</span></div>`).join('')}
    </section>
    ${d.tasks.length ? `<div data-ui="wstable"><h2>Tasks this week</h2>${wsFilterBar(d)}<div id="ws-table-area"></div></div>`
    : `<div class="empty big">Nothing to report for this week. ${d.statuses.length || d.overdue_rule ? '' : 'Pick at least one status above.'}</div>`}`;
}

async function renderCalendar() {
  const cfg = S.tree.settings || {};
  const ws = cfg.week_start === 'sun' ? 'sun' : 'mon';
  const C = S.cal;
  const today = todayISO();
  const wk0 = weekStartOf(C.anchor, ws);
  const wk1 = addDays(wk0, 6);
  let g0; let g1; let title; let month = -1;
  if (C.mode === 'week') { g0 = wk0; g1 = wk1; title = rangeLabel(wk0, wk1); } else {
    const a = parseISO(C.anchor);
    month = a.getMonth();
    const last = isoOf(new Date(a.getFullYear(), month + 1, 0));
    g0 = weekStartOf(isoOf(new Date(a.getFullYear(), month, 1)), ws);
    g1 = addDays(weekStartOf(last, ws), 6);
    title = a.toLocaleDateString([], { month: 'long', year: 'numeric' });
  }
  const sites = S.tree.sites || [];
  const inc = sites.filter((s) => !C.off.has(s.id));
  const sq = inc.length === sites.length ? '' : `&site_ids=${inc.map((s) => s.id).join(',')}`; // empty list = no sites
  const [cal, sum] = await Promise.all([api('GET', `/calendar?start=${g0}&end=${g1}${sq}`), api('GET', `/week-summary?start=${wk0}${sq}`)]);
  S.weekSum = sum;
  const byDay = {};
  cal.tasks.forEach((t) => { (byDay[t.due_date] = byDay[t.due_date] || []).push(t); });
  (cal.planned || []).forEach((g) => { (byDay[g.due_date] = byDay[g.due_date] || []).push({ ...g, planned: true }); });
  const MAX = 4;
  const days = [];
  for (let d = g0; d <= g1; d = addDays(d, 1)) days.push(d);
  const cells = days.map((d) => {
    const ts = byDay[d] || [];
    const shown = C.mode === 'week' ? ts : ts.slice(0, MAX);
    const pd = parseISO(d);
    const cls = [pd.getMonth() !== month && C.mode !== 'week' ? 'other' : '', d === today ? 'today' : '',
      C.mode !== 'week' && d >= wk0 && d <= wk1 ? 'selwk' : '', d < today ? 'past' : ''].join(' ');
    const label = C.mode === 'week' ? fmtDay(d, { weekday: 'short', day: 'numeric' }) : pd.getDate();
    const nice = fmtDay(d, { weekday: 'short', day: 'numeric', month: 'short' });
    return `<div class="cal-day ${cls}" data-act="cal-add" data-date="${d}">
      <button class="cal-add" data-act="cal-add" data-date="${d}" title="Add tasks due ${esc(nice)}" aria-label="Add tasks due ${esc(nice)}">＋</button>
      <button class="cal-dn" data-act="cal-pick" data-date="${d}" title="Show the week of ${esc(fmtDay(d, { day: 'numeric', month: 'short' }))} in the summary">${esc(label)}</button>
      <div class="cal-list" data-date="${d}">${shown.map((t) => calChip(t, today, C.mode === 'week')).join('')}</div>
      ${ts.length > shown.length ? `<button class="link small cal-more" data-act="cal-week" data-date="${d}">+${ts.length - shown.length} more</button>` : ''}
    </div>`;
  }).join('');
  $('#main').innerHTML = `
    <header class="page-h"><div><h1>Calendar</h1>
      <div class="sub">Open tasks by due date${cal.show_closed ? ' (closed shown too)' : ''}. Drag a task to another day to change its due date. Click a day (or ＋) to add tasks due that day.</div></div>
      <div class="actions">${uiBtn()}</div></header>
    <div class="cal-tools">
      <div class="ui-pick site-pick" data-ui="sitepick">
        <button class="btn sm ${inc.length === sites.length ? '' : 'on'}" data-act="ui-menu" data-menu="sites" aria-expanded="${C.menu}" title="Choose which sites the calendar and week summary include">
          Sites: ${esc(inc.length === sites.length ? 'All' : !inc.length ? 'None' : inc.length === 1 ? inc[0].name : `${inc.length} of ${sites.length}`)} ▾</button>
        <div class="ui-menu" ${C.menu ? '' : 'hidden'}><div class="ui-menu-h">Include in calendar and week summary</div>
          ${sites.map((s) => `<label class="chk"><input type="checkbox" ${C.off.has(s.id) ? '' : 'checked'} data-change="cal-site-toggle" data-id="${s.id}">${esc(s.name)}</label>`).join('')}
          <div class="pick-all"><button class="link small" data-act="cal-sites" data-on="1">All</button><button class="link small" data-act="cal-sites" data-on="0">None</button>
            ${sites.length > 1 ? `<span class="muted small">Only:</span>${sites.map((s) => `<button class="link small" data-act="cal-sites-only" data-id="${s.id}">${esc(s.name)}</button>`).join('')}` : ''}</div>
        </div></div>
      <div class="segctl" role="group" aria-label="Navigate">
        <button data-act="cal-nav" data-dir="-1" title="Previous">‹</button>
        <button data-act="cal-nav" data-dir="0">Today</button>
        <button data-act="cal-nav" data-dir="1" title="Next">›</button></div>
      <span class="cal-title">${esc(title)}</span>
      <div class="segctl" role="group" aria-label="Calendar view">
        <button class="${C.mode === 'week' ? '' : 'on'}" data-act="cal-mode" data-mode="month">Month</button>
        <button class="${C.mode === 'week' ? 'on' : ''}" data-act="cal-mode" data-mode="week">Week</button></div>
    </div>
    <div class="cal ${C.mode === 'week' ? 'week' : 'month'}" id="cal" data-ui="cal">
      ${dayNames(ws).map((n) => `<div class="cal-hd">${n}</div>`).join('')}${cells}</div>
    ${weekSummary(sum)}`;
  const wf = $('#ws-filter');
  if (wf) {
    // redraw only on a real change: the search box also fires "change" when it loses focus, and redrawing then
    // would replace the button you are clicking (e.g. "Clear filter") before the click lands
    const set = (e) => {
      const pk = e.target.dataset.wsfPick;
      if (pk) { // a tick box: read every box in that list (safe when both "input" and "change" fire)
        const all = [...e.target.closest('.ui-menu').querySelectorAll('input[data-wsf-pick]')]; const on = all.filter((c) => c.checked).map((c) => c.value);
        S.wsf[pk] = on.length === all.length ? null : on; renderWsTable(); return;
      }
      const k = e.target.dataset.wsf; if (!k || S.wsf[k] === e.target.value) return; S.wsf[k] = e.target.value; renderWsTable();
    };
    wf.addEventListener('input', set); wf.addEventListener('change', set);
  }
  renderWsTable();
  if (window.Sortable) document.querySelectorAll('#cal .cal-list').forEach((el) => window.Sortable.create(el, {
    group: 'cal', sort: false, animation: 140, delay: 150, delayOnTouchOnly: true, ghostClass: 'drag-ghost', filter: '.planned', preventOnFilter: false,
    onEnd: async (evt) => {
      if (evt.to === evt.from) return;
      const d = evt.to.dataset.date;
      try { await api('PATCH', `/tasks/${evt.item.dataset.id}`, { due_date: d }); toast(`Due → ${fmtDate(d)}`); } catch (_) { /* toast */ }
      await refresh();
    },
  }));
}

/* ------------------------------------------------------------------ show / hide parts of each page */
// Every page lists the parts people can switch off. A part is an element with data-ui="<name>" in #main,
// or a detail of task rows (where / tags / counts) switched off with a uih-<name> class on #main.
// Saved in settings.ui_hidden as "<page>.<name>", so it follows you to other devices.
const ROW_PARTS = [['where', 'Site › project under each task'], ['tags', 'Tags on tasks'], ['counts', 'Subtask / note counts on tasks']];
const UI_PARTS = {
  dashboard: [['quickadd', 'Quick add button'], ['kpis', 'Summary tiles'], ['workload', 'Workload by site'], ['sites', 'Site cards']],
  calendar: [['sitepick', 'Site focus picker'], ['cal', 'Calendar'], ['wsrules', 'Week summary: counting rules'], ['wskpis', 'Week summary: numbers'],
    ['wsfilter', 'Week summary: table filter'], ['wstable', 'Week summary: task table']],
  group: [['tools', 'Grouping controls'], ...ROW_PARTS],
  repeat: [['help', 'How it works box'], ['list', 'Repeating task list']],
  site: [['info', 'Site info (contact, access…)'], ['summary', 'Summary tiles'], ['projects', 'Projects'], ['closed', 'Closed projects'], ['notes', 'Site notes']],
  project: [['details', 'Project details'], ['kpis', 'Summary tiles'], ['add', 'Add-task box'], ['tools', 'Board / list tools'], ['tasks', 'Board / list'],
    ['notes', 'Project notes'], ROW_PARTS[1], ROW_PARTS[2]],
  search: [['tasks', 'Tasks'], ['notes', 'Notes'], ...ROW_PARTS],
  settings: [['appearance', 'Appearance'], ['statuses', 'Task statuses'], ['templates', 'Checklist templates'], ['general', 'General'], ['week', 'Calendar & week summary']],
};
const uiParts = (page) => UI_PARTS[page] || (VIEWS[page] ? ROW_PARTS : []);
const uiOff = (page) => new Set(((S.tree && S.tree.settings) || {}).ui_hidden ? S.tree.settings.ui_hidden
  .filter((k) => k.startsWith(page + '.')).map((k) => k.slice(page.length + 1)) : []);

function uiBtn() {
  const page = S.route.page; const parts = uiParts(page);
  if (!parts.length) return '';
  const off = uiOff(page);
  return `<div class="ui-pick"><button class="btn sm ghost" data-act="ui-menu" aria-expanded="false" title="Choose what this page shows">👁 Show / hide${off.size ? ` <span class="ui-n">${off.size} hidden</span>` : ''}</button>
    <div class="ui-menu" hidden><div class="ui-menu-h">Show on this page</div>
      ${parts.map(([k, label]) => `<label class="chk"><input type="checkbox" ${off.has(k) ? '' : 'checked'} data-change="ui-toggle" data-key="${k}">${esc(label)}</label>`).join('')}
      <button class="link small" data-act="ui-all">Show everything</button></div></div>`;
}

function applyUi() {
  const m = $('#main'); const off = uiOff(S.route.page);
  [...m.classList].filter((c) => c.startsWith('uih-')).forEach((c) => m.classList.remove(c));
  off.forEach((k) => m.classList.add('uih-' + k));
  m.querySelectorAll('[data-ui]').forEach((el) => {
    const hide = off.has(el.dataset.ui);
    el.classList.toggle('ui-hidden', hide);
    if (el.tagName === 'H2') { // a heading owns what follows it, up to the next heading
      for (let n = el.nextElementSibling; n && n.tagName !== 'H2' && !n.dataset.ui; n = n.nextElementSibling) n.classList.toggle('ui-hidden', hide);
    }
  });
  const n = $('.ui-pick:not(.site-pick) .btn', m);
  if (n) n.innerHTML = `👁 Show / hide${off.size ? ` <span class="ui-n">${off.size} hidden</span>` : ''}`;
}

async function saveUi(page, off) {
  const keep = ((S.tree.settings || {}).ui_hidden || []).filter((k) => !k.startsWith(page + '.'));
  const list = [...keep, ...[...off].map((k) => `${page}.${k}`)];
  S.tree.settings.ui_hidden = list;
  applyUi();
  try { await api('PATCH', '/settings', { ui_hidden: list }); } catch (_) { /* toast shown */ }
}

/* ------------------------------------------------------------------ group by: site / project / status / tag */
const GROUP_BY = [['site', 'Site'], ['project', 'Project'], ['status', 'Status'], ['tag', 'Tag']];
S.grp = { by: 'site', then: '', closed: false };
try { Object.assign(S.grp, JSON.parse(localStorage.getItem('td_group') || '{}')); } catch (_) { /* ignore */ }
S.grpCollapsed = new Set();
const saveGrp = () => { try { localStorage.setItem('td_group', JSON.stringify(S.grp)); } catch (_) { /* ignore */ } };

function groupKeys(t, by) {
  // -> [[id, label, sortKey, extra]] ; a task with several tags is in each tag's group
  const siteIdx = (id) => { const i = (S.tree.sites || []).findIndex((s) => s.id === id); return i < 0 ? 999 : i; };
  if (by === 'site') return [[`s${t.site_id}`, t.site_name, [siteIdx(t.site_id)]]];
  if (by === 'project') return [[`p${t.project_id}`, t.project_name, [siteIdx(t.site_id), t.project_name.toLowerCase()], { where: t.site_name, no: t.project_no }]];
  if (by === 'status') return [[`t${t.status}`, stLabel(t.status), [STATUS_META.findIndex((x) => x.key === t.status)], { st: t.status }]];
  const tags = tagList(t.tags);
  return tags.length ? tags.map((x) => [`g${x.toLowerCase()}`, x, [0, x.toLowerCase()]]) : [['g', 'No tag', [1, '']]];
}

function groupTasks(tasks, by) {
  const map = new Map();
  tasks.forEach((t) => groupKeys(t, by).forEach(([id, label, sort, extra]) => {
    if (!map.has(id)) map.set(id, { id, label, sort, extra: extra || {}, tasks: [] });
    map.get(id).tasks.push(t);
  }));
  const cmp = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { if (a[i] < b[i]) return -1; if (a[i] > b[i]) return 1; } return 0; };
  return [...map.values()].sort((a, b) => cmp(a.sort, b.sort) || a.label.localeCompare(b.label));
}

function groupBlock(g, path, level, then, today) {
  const over = g.tasks.filter((t) => !isClosed(t.status) && t.due_date && t.due_date < today).length;
  const key = path + '/' + g.id;
  const closed = S.grpCollapsed.has(key);
  const head = `<button class="grp-h l${level}" data-act="grp-toggle" data-key="${esc(key)}" aria-expanded="${!closed}">
      <span class="caret">${closed ? '▸' : '▾'}</span>${g.extra.st ? `<span class="dot" data-st="${esc(g.extra.st)}"></span>` : ''}
      <span class="grp-name">${esc(g.label)}</span>${g.extra.no ? `<span class="pno">${esc(g.extra.no)}</span>` : ''}
      ${g.extra.where ? `<span class="grp-where">${esc(g.extra.where)}</span>` : ''}
      <span class="grp-n">${g.tasks.length}</span>${over ? `<span class="grp-over">${over} overdue</span>` : ''}</button>`;
  if (closed) return `<section class="grp l${level}">${head}</section>`;
  const body = then
    ? groupTasks(g.tasks, then).map((sg) => groupBlock(sg, key, level + 1, '', today)).join('')
    : `<div class="tlist">${g.tasks.map((t) => taskRow(t, true)).join('')}</div>`;
  return `<section class="grp l${level}">${head}<div class="grp-b">${body}</div></section>`;
}

async function renderGroup() {
  const G = S.grp;
  if (!GROUP_BY.some(([k]) => k === G.by)) G.by = 'site';
  if (G.then === G.by || (G.then && !GROUP_BY.some(([k]) => k === G.then))) G.then = '';
  const d = await api('GET', `/tasks?closed=${G.closed ? 1 : 0}`);
  const today = todayISO();
  const PO = { crit: 0, high: 1, med: 2, low: 3 };
  const tasks = d.tasks.slice().sort((a, b) => (!a.due_date - !b.due_date) || (a.due_date || '').localeCompare(b.due_date || '') || PO[a.priority] - PO[b.priority] || a.id - b.id);
  const groups = groupTasks(tasks, G.by);
  const label = (k) => (GROUP_BY.find((x) => x[0] === k) || [, ''])[1].toLowerCase();
  const multiTag = (G.by === 'tag' || G.then === 'tag') && tasks.some((t) => tagList(t.tags).length > 1);
  $('#main').innerHTML = `
    <header class="page-h"><div><h1>Group by</h1>
      <div class="sub">${tasks.length} ${G.closed ? '' : 'open '}task${tasks.length === 1 ? '' : 's'} by ${label(G.by)}${G.then ? ` then ${label(G.then)}` : ''}${multiTag ? ' · a task with several tags shows under each tag' : ''}</div></div>
      <div class="actions">${uiBtn()}</div></header>
    <div class="grp-tools" data-ui="tools">
      <span class="lbl">Group by</span>
      <div class="segctl" role="group" aria-label="Group by">${GROUP_BY.map(([k, l]) => `<button class="${G.by === k ? 'on' : ''}" data-act="grp-by" data-key="${k}">${l}</button>`).join('')}</div>
      <label class="grp-then">then by <select data-change="grp-then" aria-label="Then group by"><option value="">nothing</option>${GROUP_BY.filter(([k]) => k !== G.by).map(([k, l]) => `<option value="${k}" ${G.then === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="chk"><input type="checkbox" ${G.closed ? 'checked' : ''} data-change="grp-closed">Include closed tasks</label>
      <span class="grow"></span>
      <button class="link small" data-act="grp-all" data-open="1">Expand all</button>
      <button class="link small" data-act="grp-all" data-open="0">Collapse all</button>
    </div>
    <div class="grp-list">${groups.map((g) => groupBlock(g, G.by + (G.then ? '+' + G.then : ''), 1, G.then, today)).join('')
      || `<div class="empty big">No ${G.closed ? '' : 'open '}tasks.</div>`}</div>`;
}

/* ------------------------------------------------------------------ repeating tasks */
// A rule makes the next task by itself `lead_days` before it's due (server side), e.g. a monthly report.
const UNITS = [['day', 'day(s)'], ['week', 'week(s)'], ['month', 'month(s)'], ['year', 'year(s)']];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function repeatText(r) {
  const n = +r.every || 1; const d = parseISO(r.first_due);
  const unit = { day: 'day', week: 'week', month: 'month', year: 'year' }[r.unit];
  const head = n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
  if (r.unit === 'week') return `${head} on ${WEEKDAYS[d.getDay()]}`;
  if (r.unit === 'month') return `${head} on day ${d.getDate()}`;
  if (r.unit === 'year') return `${head} on ${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}`;
  return head;
}
function nextDates(r, from, count) { // same maths as the server: months keep the first due date's day
  const out = []; let d = from || r.first_due; const anchor = +r.first_due.slice(8, 10);
  while (out.length < count) {
    if (r.end_date && d > r.end_date) break;
    out.push(d);
    if (r.unit === 'day' || r.unit === 'week') d = addDays(d, (+r.every || 1) * (r.unit === 'week' ? 7 : 1));
    else {
      const x = parseISO(d); const mo = x.getMonth() + (+r.every || 1) * (r.unit === 'year' ? 12 : 1);
      const y = x.getFullYear() + Math.floor(mo / 12); const m = ((mo % 12) + 12) % 12;
      d = isoOf(new Date(y, m, Math.min(anchor, new Date(y, m + 1, 0).getDate())));
    }
  }
  return out;
}
const fillTokens = (title, iso) => {
  const d = parseISO(iso); const t = new Date(d); t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7));
  const w1 = new Date(t.getFullYear(), 0, 4); const wk = 1 + Math.round(((t - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7);
  return title.replace(/\{month\}/g, d.toLocaleDateString('en', { month: 'short' })).replace(/\{year\}/g, iso.slice(0, 4))
    .replace(/\{date\}/g, iso).replace(/\{week\}/g, 'W' + String(wk).padStart(2, '0'));
};

function openRepeatForm(rule, prefill) {
  const r = rule || { title: '', project_id: null, priority: 'med', tags: '', template_id: null, every: 1, unit: 'month', first_due: addDays(todayISO(), 7), lead_days: 7, end_date: null, ...(prefill || {}) };
  const tpls = (S.tree.templates || []);
  modal(rule ? 'Edit repeating task' : 'New repeating task', `
    <label>Title <input name="title" maxlength="300" required value="${esc(r.title)}" placeholder="Monthly SIEM health check report ({month})"></label>
    <p class="hint rp-tokens">Optional placeholders: <code>{month}</code> → Jan · <code>{week}</code> → W03 · <code>{date}</code> → 2027-01-19 · <code>{year}</code> → 2027</p>
    <div class="rp-grid">
      <label class="wide">Project <select name="project_id" required>${qaProjectOptions(r.project_id)}</select></label>
      <label>Priority <select name="priority">${opts(PRIOS, r.priority)}</select></label>
      <label>Checklist <select name="template_id"><option value="">None</option>${tpls.map((t) => `<option value="${t.id}" ${+r.template_id === t.id ? 'selected' : ''}>${esc(t.name)} (${t.count})</option>`).join('')}</select></label>
      <label class="wide">Tags <input name="tags" value="${esc(r.tags || '')}" placeholder="report, monthly"></label>
    </div>
    <fieldset class="rp-when"><legend>When</legend>
      <div class="rp-row">Repeat every <input name="every" type="number" min="1" max="99" value="${esc(r.every)}" class="rp-num" aria-label="Every">
        <select name="unit" aria-label="Unit">${opts(UNITS, r.unit)}</select></div>
      <div class="rp-row"><label>First due date <input name="first_due" type="date" required value="${esc(r.first_due)}"></label>
        <label>Ends (optional) <input name="end_date" type="date" value="${esc(r.end_date || '')}"></label></div>
      <div class="rp-row">Create each task <input name="lead_days" type="number" min="0" max="90" value="${esc(r.lead_days)}" class="rp-num" aria-label="Days before"> day(s) before it's due</div>
    </fieldset>
    <div class="rp-preview" aria-live="polite"></div>`,
  async (f) => {
    const body = { title: f.title.trim(), project_id: +f.project_id, priority: f.priority, tags: f.tags.trim(), template_id: f.template_id ? +f.template_id : null,
      every: +f.every, unit: f.unit, first_due: f.first_due, lead_days: +f.lead_days, end_date: f.end_date || null };
    if (!body.title) { toast('Title required', true); throw new Error('title'); }
    let res;
    if (rule) res = await api('PATCH', `/recurring/${rule.id}`, body);
    else res = await api('POST', '/recurring', prefill && prefill.from_task_id ? { ...body, from_task_id: prefill.from_task_id } : body);
    toast(`${rule ? 'Saved' : 'Repeating task created'}${res && res.created ? ` · ${res.created} task${res.created === 1 ? '' : 's'} created now` : ''}`);
    await refresh({ drawer: true }); // the open task panel shows its new 🔁 line
  }, rule ? 'Save' : 'Create');
  const f = $('#modal form'); f.classList.add('rp-card-form');
  const preview = () => {
    const v = Object.fromEntries(new FormData(f).entries());
    if (!v.first_due || !(+v.every >= 1)) { $('.rp-preview', f).innerHTML = ''; return; }
    const rr = { ...v, every: +v.every, end_date: v.end_date || null };
    const from = rule && rule.next_due ? rule.next_due : v.first_due;
    const ds = nextDates(rr, rule && rule.first_due === v.first_due && rule.unit === v.unit && +rule.every === +v.every ? from : v.first_due, 4);
    const lead = +v.lead_days || 0;
    $('.rp-preview', f).innerHTML = ds.length ? `<b>${esc(repeatText(rr))}</b> · each task appears ${lead ? `${lead} day${lead === 1 ? '' : 's'} before` : 'on'} its due date
      <ul>${ds.map((d) => `<li><span class="rp-d">${esc(fmtDate(d))}</span> ${esc(fillTokens(v.title || 'Task', d))} <span class="muted small">appears ${esc(fmtDate(addDays(d, -lead)))}</span></li>`).join('')}</ul>`
      : '<span class="muted">Ends before the first due date.</span>';
  };
  f.addEventListener('input', preview); f.addEventListener('change', preview); preview();
}

async function renderRepeat() {
  const rules = await api('GET', '/recurring');
  const today = todayISO();
  $('#main').innerHTML = `
    <header class="page-h"><div><h1>Repeating tasks</h1>
      <div class="sub">${rules.filter((r) => r.active).length} active · TaskDude creates each task by itself, ahead of its due date</div></div>
      <div class="actions">${uiBtn()}<button class="btn primary" data-act="repeat-new">＋ New repeating task</button></div></header>
    <section class="card rp-help" data-ui="help"><b>How it works:</b> set it once (for example <i>Monthly SIEM health check report ({month})</i>, every month,
      created 7 days before). The task shows up on your board and dashboard 7 days before it's due, even if last month's one is still open.
      Upcoming ones show as dashed tasks on the Calendar. Tip: open any task and press <b>🔁 Make repeating</b>.</section>
    <div class="rp-list" data-ui="list">${rules.map((r) => {
      const state = !r.active ? '<span class="rp-badge off">Paused</span>' : r.ended ? '<span class="rp-badge off">Ended</span>' : '';
      const appears = addDays(r.next_due, -r.lead_days);
      return `<div class="rp-item ${r.active && !r.ended ? '' : 'off'}">
        <div class="rp-main"><div class="rp-title">🔁 ${esc(r.title)} ${state}</div>
          <div class="where">${esc(r.site_name || '?')} › ${esc(r.project_name || 'project deleted')}${r.project_no ? ` <span class="pno">${esc(r.project_no)}</span>` : ''}${r.tags ? ` · ${tagList(r.tags).map((x) => `<span class="tag">${esc(x)}</span>`).join('')}` : ''}</div></div>
        <div class="rp-sched"><b>${esc(repeatText(r))}</b><span class="muted small">created ${r.lead_days ? `${r.lead_days} day${r.lead_days === 1 ? '' : 's'} before` : 'on the day'}${r.end_date ? ` · until ${esc(fmtDate(r.end_date))}` : ''}</span></div>
        <div class="rp-next">${r.active && !r.ended ? `<b>Next: ${esc(fmtDate(r.next_due))}</b><span class="muted small">${esc(fillTokens(r.title, r.next_due))} · appears ${appears <= today ? 'today' : esc(fmtDate(appears))}</span>` : '<span class="muted">No next task</span>'}</div>
        <div class="rp-count"><b>${r.created_count}</b><span class="muted small">created${r.open_count ? ` · ${r.open_count} open` : ''}</span></div>
        <div class="rp-acts">
          <button class="btn sm" data-act="repeat-edit" data-id="${r.id}">Edit</button>
          <button class="btn sm ghost" data-act="repeat-toggle" data-id="${r.id}" data-on="${r.active ? 0 : 1}">${r.active ? 'Pause' : 'Resume'}</button>
          ${r.active && !r.ended ? `<button class="btn sm ghost" data-act="repeat-now" data-id="${r.id}" title="Create the ${esc(fmtDate(r.next_due))} task right now">Create next now</button>` : ''}
          <button class="btn sm ghost danger" data-act="repeat-del" data-id="${r.id}">Delete</button></div>
      </div>`;
    }).join('') || '<div class="empty big">No repeating tasks yet. Create one, or open a task and press 🔁 Make repeating.</div>'}</div>`;
}

/* ------------------------------------------------------------------ settings */
async function renderSettings() {
  const [sts, tpls] = await Promise.all([api('GET', '/statuses'), api('GET', '/templates')]);
  const cfg = S.tree.settings || {};
  $('#main').innerHTML = `
    <header class="page-h"><div><h1>Settings</h1><div class="sub">Make TaskDude fit how you work. Changes save automatically.</div></div><div class="actions">${uiBtn()}</div></header>

    <h2 data-ui="appearance">Appearance</h2>
    <section class="card appear">
      <div class="ap-row"><span class="ap-l">Theme</span>
        <div class="segctl" role="group" aria-label="Theme">${[['system', '🖥 System'], ['light', '☀ Light'], ['notebook', '📓 Notebook'], ['dark', '☾ Dark']].map(([k, l]) =>
          `<button class="${(cfg.theme || 'system') === k ? 'on' : ''}" data-act="set-theme" data-theme="${k}">${l}</button>`).join('')}</div></div>
      <div class="ap-row"><span class="ap-l">Accent colour</span>
        <div class="swatches">${ACCENTS.map(([k, l]) => `<button class="sw sw-${k} ${(cfg.accent || 'teal') === k ? 'on' : ''}" data-act="set-accent" data-accent="${k}" title="${l}" aria-label="${l}"></button>`).join('')}</div></div>
    </section>

    <h2 data-ui="statuses">Task statuses</h2>
    <section class="card st-card">
      <div class="st-row st-head"><span></span><span>Colour</span><span>Name</span><span>Group</span><span>Board</span><span>Dashboard</span><span>Tasks</span><span></span></div>
      <div id="st-list">${sts.map((x) => `
        <div class="st-row" data-key="${esc(x.key)}" data-st="${esc(x.key)}">
          <span class="handle" title="Drag to reorder">⋮⋮</span>
          <input type="color" value="${esc(x.color)}" data-change="st-field" data-key="${esc(x.key)}" data-field="color" aria-label="Colour">
          <input class="st-label" value="${esc(x.label)}" maxlength="40" data-change="st-field" data-key="${esc(x.key)}" data-field="label" aria-label="Name">
          <select data-change="st-field" data-key="${esc(x.key)}" data-field="grp" aria-label="Group">${opts(GROUPS, x.grp)}</select>
          <label class="chk"><input type="checkbox" ${x.on_board ? 'checked' : ''} data-change="st-field" data-key="${esc(x.key)}" data-field="on_board"><span class="sr">Board</span></label>
          <label class="chk"><input type="checkbox" ${x.on_dashboard ? 'checked' : ''} data-change="st-field" data-key="${esc(x.key)}" data-field="on_dashboard"><span class="sr">Dashboard</span></label>
          <span class="st-count">${x.task_count}</span>
          <button class="icon sm" data-act="st-del" data-key="${esc(x.key)}" data-n="${x.task_count}" title="Delete status">×</button>
        </div>`).join('')}</div>
      <form id="st-add" class="st-add">
        <input type="color" name="color" value="#8b96a3" aria-label="Colour">
        <input name="label" placeholder="New status, e.g. Waiting PO" maxlength="40" required>
        <select name="grp">${opts(GROUPS, 'me')}</select>
        <button class="btn primary sm" type="submit">Add status</button>
      </form>
      <p class="hint">Drag ⋮⋮ to reorder (board columns follow this order). <b>Group</b> decides behaviour:
        <i>On me</i> counts as your workload, <i>Waiting on others</i> shows in the “Waiting on others” view, <i>Closed</i> is finished and never overdue.
        <b>Board</b> = shown as a column, <b>Dashboard</b> = shown as a counter.</p>
    </section>

    <h2 data-ui="templates">Checklist templates</h2>
    <div class="tpl-grid">${tpls.map((t) => `
      <section class="card tpl">
        <div class="tpl-h"><input value="${esc(t.name)}" maxlength="100" data-change="tpl-name" data-id="${t.id}" aria-label="Template name">
          <button class="icon sm" data-act="tpl-del" data-id="${t.id}" title="Delete template">×</button></div>
        <textarea rows="7" data-change="tpl-subs" data-id="${t.id}" aria-label="Checklist items">${esc(t.subtasks.join('\n'))}</textarea>
        <div class="muted small">${t.subtasks.length} items · one per line</div>
      </section>`).join('')}
      <button class="card tpl add" data-act="tpl-add">+ New template</button>
    </div>

    <h2 data-ui="general">General</h2>
    <section class="card gen">
      <label>Default project view <select data-change="setting" data-field="default_project_view">${opts([['board', 'Board (Kanban)'], ['list', 'List']], cfg.default_project_view)}</select></label>
      <label>Board layout <select data-change="setting" data-field="board_layout">${opts([['grid', 'Grid: columns wrap to new rows'], ['row', 'Single row: scroll sideways']], cfg.board_layout)}</select></label>
      <label>Dashboard detail <select data-change="setting" data-field="dashboard_mode">${opts([['simple', 'Simple: On me / Waiting'], ['detailed', 'Detailed: every status']], cfg.dashboard_mode)}</select></label>
      <label>“Due soon” window (days) <input type="number" min="1" max="90" value="${esc(cfg.due_soon_days)}" data-change="setting" data-field="due_soon_days"></label>
    </section>

    <h2 data-ui="week">Calendar &amp; week summary</h2>
    <section class="card wk-set">
      <div class="gen">
        <label>Week starts on <select data-change="setting" data-field="week_start">${opts([['mon', 'Monday'], ['sun', 'Sunday']], cfg.week_start)}</select></label>
        <label>Which due dates count <select data-change="setting" data-field="week_scope">${opts(SCOPES, cfg.week_scope)}</select></label>
      </div>
      <div class="wk-sts"><span class="ap-l">Count these statuses as work for the week</span>
        ${sts.map((x) => `<label class="chk" data-st="${esc(x.key)}"><input type="checkbox" ${(cfg.week_statuses || []).includes(x.key) ? 'checked' : ''} data-change="week-status" data-key="${esc(x.key)}"><span class="dot"></span>${esc(x.label)}</label>`).join('')}</div>
      <label class="chk"><input type="checkbox" ${cfg.week_overdue ? 'checked' : ''} data-change="setting" data-field="week_overdue">
        Also count every open task past its due date (any status)</label>
      <label class="chk"><input type="checkbox" ${cfg.calendar_show_closed ? 'checked' : ''} data-change="setting" data-field="calendar_show_closed">
        Show closed tasks on the calendar</label>
      <p class="hint">The week summary on the Calendar page counts tasks in the ticked statuses, filtered by “Which due dates count”,
        plus overdue tasks if that box is ticked. Projects marked Done and archived sites are left out. Counts use each task's <i>current</i> status.</p>
    </section>
    <p class="about">TaskDude ${esc(S.tree.version ? 'v' + S.tree.version : '')} · open source under the MIT License ·
      bundles SortableJS (MIT) and Nunito (SIL OFL 1.1).</p>`;
  paint($('#main'));
  if (window.Sortable) window.Sortable.create($('#st-list'), {
    handle: '.handle', animation: 150,
    onEnd: async () => {
      const keys = [...$('#st-list').children].map((r) => r.dataset.key);
      try { await api('POST', '/statuses/order', { keys }); toast('Order saved'); } catch (_) { /* toast */ }
      await loadTree(); renderSidebar();
    },
  });
  $('#st-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target).entries());
    try { await api('POST', '/statuses', { label: f.label.trim(), color: f.color, grp: f.grp }); toast('Status added'); await refresh(); } catch (_) { /* toast */ }
  });
}

async function renderDrawer(id) {
  let t;
  try { t = await api('GET', `/tasks/${id}`); } catch (_) { closeDrawer(); return; }
  const subDone = t.subtasks.filter((x) => x.done).length;
  const dr = $('#drawer');
  dr.innerHTML = `
    <div class="drawer-h">
      <div class="crumbs"><a href="#/site/${t.site_id}">${esc(t.site_name)}</a> › <a href="#/project/${t.project_id}">${esc(t.project_name)}</a></div>
      <button class="icon" data-act="close-drawer" title="Close (Esc)">×</button>
    </div>
    <textarea class="title-input" rows="2" data-change="field" data-kind="tasks" data-id="${id}" data-field="title" aria-label="Task title">${esc(t.title)}</textarea>
    <div class="fields">
      <label>Status <select class="status-sel" data-st="${esc(t.status)}" data-change="field" data-kind="tasks" data-id="${id}" data-field="status">${opts(statusOpts(), t.status)}</select></label>
      <label>Priority <select data-change="field" data-kind="tasks" data-id="${id}" data-field="priority">${opts(PRIOS, t.priority)}</select></label>
      <label>Due <input type="date" value="${esc(t.due_date || '')}" data-change="field" data-kind="tasks" data-id="${id}" data-field="due_date"></label>
      <label class="wide">Tags <input value="${esc(t.tags)}" placeholder="fortinet, faz, cab" data-change="field" data-kind="tasks" data-id="${id}" data-field="tags"></label>
    </div>
    ${(() => {
      const rr = t.recur_id && ((S.tree && S.tree.recurring) || []).find((x) => x.id === t.recur_id);
      return rr ? `<div class="rp-inline">🔁 <span><b>${esc(repeatText(rr))}</b>${rr.active ? ` · next ${esc(fmtDate(rr.next_due))}` : ' · paused'}</span>
          <button class="link small" data-act="repeat-edit" data-id="${rr.id}">Edit repeat</button></div>`
        : `<div class="rp-inline none"><button class="btn sm ghost" data-act="repeat-from-task" data-id="${id}" title="Create this task again on a schedule">🔁 Make repeating</button></div>`;
    })()}
    <h3>Subtasks <span class="muted">${subDone}/${t.subtasks.length}</span></h3>
    <div class="subs">${t.subtasks.map((st) => `
      <div class="sub ${st.done ? 'done' : ''}">
        <input type="checkbox" ${st.done ? 'checked' : ''} data-change="sub-done" data-id="${st.id}" aria-label="Done">
        <input class="sub-title" value="${esc(st.title)}" data-change="field" data-kind="subtasks" data-id="${st.id}" data-field="title">
        <button class="icon sm ${st.notes.length ? 'has' : ''}" data-act="toggle-sub-notes" data-id="${st.id}" title="Notes">✎${st.notes.length || ''}</button>
        <button class="icon sm" data-act="del-sub" data-id="${st.id}" title="Delete subtask">×</button>
      </div>
      ${S.openSubNotes.has(st.id) ? `<div class="sub-notes">${notesBlock(st.notes, 'subtask_id', st.id, true)}</div>` : ''}`).join('')}
    </div>
    <input class="add-sub" data-enter="add-sub" data-task="${id}" placeholder="+ Add subtask, Enter" autocomplete="off">
    <h3>Notes / log</h3>
    ${notesBlock(t.notes, 'task_id', id)}
    <div class="drawer-foot"><span class="muted">Created ${fmtTs(t.created_at)}${t.done_at ? ' · done ' + esc(t.done_at) : ''}</span>
      <button class="btn ghost danger sm" data-act="del-task" data-id="${id}">Delete task</button></div>`;
  paint(dr);
  dr.classList.add('open');
  $('#drawer-backdrop').classList.add('open');
}

function hideDrawerDom() {
  $('#drawer').classList.remove('open');
  $('#drawer-backdrop').classList.remove('open');
}

async function renderMain() {
  const r = S.route;
  try {
    if (r.page === 'dashboard') await renderDashboard();
    else if (r.page === 'calendar') await renderCalendar();
    else if (r.page === 'group') await renderGroup();
    else if (r.page === 'repeat') await renderRepeat();
    else if (VIEWS[r.page]) await renderView(r.page);
    else if (r.page === 'site') await renderSite(r.id);
    else if (r.page === 'project') await renderProject(r.id);
    else if (r.page === 'search') await renderSearch(r.q);
    else if (r.page === 'settings') await renderSettings();
    else setHash('#/dashboard');
  } catch (e) {
    if (e.message !== 'login required') $('#main').innerHTML = `<div class="empty big">Not found or error: ${esc(e.message)}</div>`;
  }
  paint($('#main'));
  applyUi();
}

async function render() {
  const prev = S.route;
  S.route = parseHash();
  if (prev.page !== S.route.page || prev.id !== S.route.id) { S.showDone = false; S.colPicker = false; S.colAdd = null; }
  document.body.classList.remove('sb-open');
  try { await loadTree(); } catch (_) { return; }
  renderSidebar();
  await renderMain();
  if (S.route.task) await renderDrawer(S.route.task); else hideDrawerDom();
}

/* refresh after a mutation; keepDrawer=true avoids re-rendering the drawer while user is editing in it */
async function refresh({ drawer = false } = {}) {
  await loadTree();
  renderSidebar();
  await renderMain();
  if (drawer && S.route.task) await renderDrawer(S.route.task);
}

/* ------------------------------------------------------------------ modals */
/* ---------------- image upload helpers */
const IMG_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMG = 10 * 1024 * 1024;

async function uploadImage(file) {
  if (!IMG_TYPES.includes(file.type)) throw new Error(`${file.name || 'file'}: only PNG, JPEG, GIF or WEBP`);
  if (file.size > MAX_IMG) throw new Error(`${file.name || 'file'}: larger than 10 MB`);
  if (window.TD_MOCK_UPLOAD) return window.TD_MOCK_UPLOAD(file);
  const r = await fetch('/api/files', { method: 'POST', credentials: 'same-origin', body: file,
    headers: { 'content-type': file.type, 'x-taskdude': '1', 'x-filename': encodeURIComponent(file.name || 'image') } });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) { showLogin(); throw new Error('login required'); }
  if (!r.ok) throw new Error(data.detail || r.statusText);
  return data;
}

async function attachTo(ta, files) {
  const imgs = [...files].filter((f) => f.type && f.type.startsWith('image/'));
  if (!imgs.length) { if (files.length) toast('Only images can be attached', true); return; }
  for (const f of imgs) {
    toast(`Uploading ${f.name || 'image'}...`);
    try {
      const r = await uploadImage(f);
      const name = (f.name || 'screenshot').replace(/[\[\]()\n]/g, '_').slice(0, 60);
      const tok = `![${name}](att:${r.id})`;
      const at = ta.selectionStart ?? ta.value.length;
      const before = ta.value.slice(0, at); const after = ta.value.slice(at);
      ta.value = before + (before && !before.endsWith('\n') ? '\n' : '') + tok + '\n' + after;
      toast('Image attached');
    } catch (e) { toast(e.message, true); }
  }
  updatePreviews(ta); ta.focus();
}

function updatePreviews(ta) {
  const box = ta.closest('.note-add') && ta.closest('.note-add').querySelector('.note-previews');
  if (!box) return;
  const ids = [...ta.value.matchAll(IMG_RE)].map((m) => m[2]);
  box.innerHTML = ids.map((id) => `<img src="${esc(fileUrl(id))}" alt="attached image ${esc(id)}">`).join('');
}

function showImage(src, name) {
  const m = $('#modal');
  m.innerHTML = `<div class="modal-card lightbox"><div class="lb-h"><span>${esc(name || 'image')}</span>
    <button type="button" class="icon" data-act="close-modal" title="Close (Esc)">×</button></div>
    <img src="${esc(src)}" alt="${esc(name || 'image')}"></div>`;
  m.classList.remove('hidden');
}

function modal(title, bodyHtml, onSubmit, submitLabel = 'Create', danger = false) {
  const m = $('#modal');
  m.innerHTML = `<form class="modal-card"><h3>${esc(title)}</h3>${bodyHtml}
    <div class="modal-actions"><button type="button" class="btn ghost" data-act="close-modal">Cancel</button>
    <button type="submit" class="btn ${danger ? 'danger-solid' : 'primary'}">${esc(submitLabel)}</button></div></form>`;
  m.classList.remove('hidden');
  const f = $('form', m);
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(f).entries());
    try { await onSubmit(data); closeModal(); } catch (_) { /* toast already shown */ }
  });
  setTimeout(() => {
    if (m.classList.contains('hidden') || m.contains(document.activeElement)) return; // closed already (Esc) / caller focused a field
    const i = $('input, select', m) || $('button[type=submit]', m); if (i) i.focus();
  }, 30);
}
function showText(title, text) {
  const m = $('#modal');
  m.innerHTML = `<div class="modal-card wide"><h3>${esc(title)}</h3><pre class="export-pre">${esc(text)}</pre>
    <div class="modal-actions"><button type="button" class="btn ghost" data-act="close-modal">Close</button>
    <button type="button" class="btn primary" data-act="copy-text">Copy</button></div></div>`;
  m.classList.remove('hidden');
}
/* ---- Quick add: many tasks at once, each with its own project */
const QA_MAX = 100;
function qaProjectOptions(selected) {
  return (S.tree.sites || []).map((s) => {
    const ps = s.projects.filter((p) => p.status !== 'done');
    return ps.length ? `<optgroup label="${esc(s.name)}">${ps.map((p) => `<option value="${p.id}" ${+selected === p.id ? 'selected' : ''}>${esc(p.name)}${p.project_no ? ` · ${esc(p.project_no)}` : ''}</option>`).join('')}</optgroup>` : '';
  }).join('');
}
const qaRow = (pid, title = '', due = '') => `<div class="qk-row">
    <input class="qk-title" maxlength="300" placeholder="Task title" aria-label="Task title" value="${esc(title)}" autocomplete="off">
    <select class="qk-proj" aria-label="Project">${qaProjectOptions(pid)}</select>
    <input class="qk-due" type="date" aria-label="Due date (optional)" title="Due date (optional)" value="${esc(due)}">
    <button type="button" class="icon qk-del" data-act="qk-del" title="Remove this row" aria-label="Remove this row">×</button>
  </div>`;

function openQuickAdd(opt = {}) { // opt.due: from the calendar, every row starts with that due date
  if (!S.tree) return;
  const all = (S.tree.sites || []).flatMap((s) => s.projects.filter((p) => p.status !== 'done'));
  if (!all.length) { toast('Create a site and a project first', true); return; }
  // from the calendar: prefer a project in the sites the calendar is showing
  const inCal = opt.due && S.cal && S.cal.off ? (S.tree.sites || []).filter((s) => !S.cal.off.has(s.id)).flatMap((s) => s.projects.filter((p) => p.status !== 'done')) : [];
  const pool = inCal.length ? inCal : all;
  let last = null;
  try { last = +localStorage.getItem('td_qa_project'); } catch (_) { /* ignore */ }
  const pid0 = pool.some((p) => p.id === last) ? last : pool[0].id;
  const due0 = opt.due || '';
  const dayTxt = due0 ? fmtDay(due0, { weekday: 'long', day: 'numeric', month: 'long' }) : '';
  modal(due0 ? `Add tasks due ${dayTxt}` : 'Quick add tasks', `
    <p class="hint qk-hint">One task per row. <b>Enter</b> = new row · paste several lines = several tasks · <b>Ctrl+Enter</b> = save.
      New tasks start as <b>${esc(stLabel((STATUS_META.find((x) => x.grp === 'me') || STATUS_META[0] || {}).key))}</b>.</p>
    <div class="qk-alls">
      <label class="qk-all">Project for all rows <select class="qk-allproj"><option value="">Choose to set every row…</option>${qaProjectOptions(null)}</select></label>
      <label class="qk-all">Due for all rows <input type="date" class="qk-alldue" value="${esc(due0)}" title="Sets the due date on every row"></label>
    </div>
    <div class="qk-rows">${qaRow(pid0, '', due0)}</div>
    <button type="button" class="link small qk-addrow" data-act="qk-add">＋ Add row</button>`,
  async () => {
    const tasks = [...document.querySelectorAll('#modal .qk-row')].map((r) => ({
      title: $('.qk-title', r).value.trim(), project_id: +$('.qk-proj', r).value, due_date: $('.qk-due', r).value || undefined,
    })).filter((t) => t.title);
    if (!tasks.length) { toast('Type at least one task', true); throw new Error('empty'); }
    await api('POST', '/tasks/bulk', { tasks });
    try { localStorage.setItem('td_qa_project', String(tasks[tasks.length - 1].project_id)); } catch (_) { /* ignore */ }
    const n = new Set(tasks.map((t) => t.project_id)).size;
    toast(`Added ${tasks.length} task${tasks.length === 1 ? '' : 's'}${n > 1 ? ` to ${n} projects` : ''}`);
    await refresh();
  }, 'Add 0 tasks');
  const f = $('#modal form');
  f.classList.add('qk-card');
  const rows = $('.qk-rows', f);
  const btn = $('button[type=submit]', f);
  const count = () => {
    const n = [...rows.querySelectorAll('.qk-title')].filter((i) => i.value.trim()).length;
    btn.textContent = `Add ${n} task${n === 1 ? '' : 's'}`; btn.disabled = !n;
  };
  const addRow = (after, title = '') => {
    if (rows.children.length >= QA_MAX) { toast(`Up to ${QA_MAX} tasks at a time`, true); return null; }
    const pid = after ? $('.qk-proj', after).value : pid0;
    const due = after ? $('.qk-due', after).value : $('.qk-alldue', f).value; // new row copies the row above
    const tmp = document.createElement('div'); tmp.innerHTML = qaRow(pid, title, due);
    const row = tmp.firstElementChild;
    if (after) after.after(row); else rows.append(row);
    return row;
  };
  f.qaAdd = () => { const r = addRow(rows.lastElementChild); if (r) $('.qk-title', r).focus(); count(); };
  f.qaDel = (row) => {
    if (rows.children.length === 1) { $('.qk-title', row).value = ''; $('.qk-due', row).value = $('.qk-alldue', f).value; $('.qk-title', row).focus(); } else {
      const prev = row.previousElementSibling || row.nextElementSibling; row.remove(); $('.qk-title', prev).focus();
    }
    count();
  };
  f.addEventListener('input', count);
  f.addEventListener('change', (e) => {
    if (e.target.classList.contains('qk-alldue')) {
      rows.querySelectorAll('.qk-due').forEach((i) => { i.value = e.target.value; });
      toast(e.target.value ? `Due ${fmtDay(e.target.value, { weekday: 'short', day: 'numeric', month: 'short' })} on every row` : 'Due date cleared on every row');
      return;
    }
    if (!e.target.classList.contains('qk-allproj') || !e.target.value) return;
    rows.querySelectorAll('.qk-proj').forEach((s) => { s.value = e.target.value; });
    toast('Project set on every row');
  });
  $('.qk-title', rows).focus();
  f.addEventListener('keydown', (e) => {
    const t = e.target;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); f.requestSubmit(); return; }
    if (!t.classList.contains('qk-title')) return;
    const row = t.closest('.qk-row');
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      if (!t.value.trim()) return;
      const next = row.nextElementSibling;
      if (next && !$('.qk-title', next).value.trim()) { $('.qk-title', next).focus(); return; }
      const r = addRow(row); if (r) $('.qk-title', r).focus();
    } else if (e.key === 'Backspace' && !t.value && rows.children.length > 1) {
      e.preventDefault(); f.qaDel(row);
    }
  });
  f.addEventListener('paste', (e) => {
    const t = e.target;
    if (!t.classList.contains('qk-title')) return;
    const lines = (e.clipboardData ? e.clipboardData.getData('text') : '').split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)]|\[[ xX]?\])\s+/, '').trim()).filter(Boolean);
    if (lines.length < 2) return; // one line: let the browser paste normally
    e.preventDefault();
    let row = t.closest('.qk-row');
    const start = t.value.trim() ? null : row;
    lines.forEach((line, i) => {
      if (i === 0 && start) { $('.qk-title', start).value = line.slice(0, 300); return; }
      const r = addRow(row, line.slice(0, 300)); if (r) row = r;
    });
    $('.qk-title', row).focus(); count();
    toast(`${lines.length} tasks pasted`);
  });
  count();
}

const closeModal = () => { $('#modal').classList.add('hidden'); $('#modal').innerHTML = ''; };
const askConfirm = (msg, fn) => modal('Are you sure?', `<p class="confirm-msg">${esc(msg)}</p>`, fn, 'Delete', true);

/* ------------------------------------------------------------------ actions */
const ACTIONS = {
  'open-task': (el) => openTask(+el.dataset.id),
  'go': (el) => setHash(el.dataset.href),
  'set-view': (el) => { try { localStorage.setItem('td_view_' + el.dataset.id, el.dataset.view); } catch (_) { /* ignore */ } renderMain(); },
  'toggle-subs': (el) => {
    const id = +el.dataset.id;
    if (S.expanded.has(id)) S.expanded.delete(id); else S.expanded.add(id);
    saveExpanded(); renderMain().then(() => { const i = $(`.si-add[data-task="${id}"]`); if (i && S.expanded.has(id) && !el.textContent.includes('/')) i.focus(); });
  },
  'expand-all': (el) => {
    const ids = el.dataset.ids.split(',').map(Number);
    ids.forEach((i) => (el.dataset.open === '1' ? S.expanded.add(i) : S.expanded.delete(i)));
    saveExpanded(); renderMain();
  },
  'board-layout': async (el) => { await api('PATCH', '/settings', { board_layout: el.dataset.layout }); await refresh(); },
  'toggle-dsite': async (el) => {
    const set = new Set((S.tree.settings || {}).dash_collapsed || []);
    const id = +el.dataset.id;
    if (set.has(id)) set.delete(id); else set.add(id);
    await api('PATCH', '/settings', { dash_collapsed: [...set] });
    await refresh();
  },
  'dsite-all': async (el) => {
    const ids = el.dataset.open === '1' ? [] : [...document.querySelectorAll('#dash-sites .dsite')].map((x) => +x.dataset.id);
    await api('PATCH', '/settings', { dash_collapsed: ids });
    await refresh();
  },
  'toggle-theme': async () => {
    const cur = document.documentElement.dataset.theme;
    let back = 'light';
    try { if (cur !== 'dark') localStorage.setItem('td_light_theme', cur); back = localStorage.getItem('td_light_theme') || 'light'; } catch (_) { /* ignore */ }
    const next = cur === 'dark' ? (back === 'notebook' ? 'notebook' : 'light') : 'dark';
    window.TD_applyTheme(next); updateThemeIcon();
    try { await api('PATCH', '/settings', { theme: next }); await loadTree(); } catch (_) { /* toast */ }
    if (S.route.page === 'settings') renderMain();
  },
  'set-theme': async (el) => { window.TD_applyTheme(el.dataset.theme); updateThemeIcon(); await api('PATCH', '/settings', { theme: el.dataset.theme }); await refresh(); },
  'set-accent': async (el) => { window.TD_applyTheme(null, el.dataset.accent); await api('PATCH', '/settings', { accent: el.dataset.accent }); await refresh(); },
  'dash-mode': async (el) => { await api('PATCH', '/settings', { dashboard_mode: el.dataset.mode }); await refresh(); },
  'view-img': (el) => showImage(el.dataset.src, el.dataset.name),
  nav: (el) => setHash(el.dataset.href),
  'quick-tasks': () => openQuickAdd(),
  'wsf-flag': (el) => { S.wsf.flag = el.dataset.key; renderWsTable(); },
  'wsf-tile': (el) => {
    const [kind, val] = el.dataset.wsfTile.split(':'); const st = S.wsf.statuses;
    if (kind === 'all') S.wsf = WSF0();
    else if (kind === 'flag') S.wsf.flag = S.wsf.flag === val ? '' : val;
    else if (kind === 'status') S.wsf.statuses = st && st.length === 1 && st[0] === val ? null : [val];
    renderWsTable();
    const tbl = $('[data-ui="wstable"]'); if (tbl && el.dataset.wsfTile !== 'all:') tbl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  'wsf-only': (el) => { S.wsf[el.dataset.kind] = [el.dataset.key]; renderWsTable(); },
  'wsf-all': (el) => { S.wsf[el.dataset.kind] = el.dataset.on === '1' ? null : []; renderWsTable(); },
  'wsf-clear': () => { S.wsf = WSF0(); renderWsTable(); },

  'repeat-new': () => openRepeatForm(null),
  'repeat-edit': async (el) => { const r = await api('GET', `/recurring/${el.dataset.id}`); openRepeatForm(r); },
  'repeat-toggle': async (el) => { await api('PATCH', `/recurring/${el.dataset.id}`, { active: el.dataset.on === '1' }); toast(el.dataset.on === '1' ? 'Resumed' : 'Paused'); await refresh({ drawer: true }); },
  'repeat-now': async (el) => { const r = await api('POST', `/recurring/${el.dataset.id}/run-next`); toast(r.id ? `Created the ${fmtDate(r.due_date)} task` : 'That task already exists'); await refresh({ drawer: true }); },
  'repeat-del': (el) => askConfirm('Delete this repeating rule? Tasks it already created stay.', async () => { await api('DELETE', `/recurring/${el.dataset.id}`); toast('Repeating rule deleted'); await refresh({ drawer: true }); }),
  'repeat-from-task': async (el) => {
    const t = await api('GET', `/tasks/${el.dataset.id}`);
    const base = t.due_date || todayISO();
    const first = nextDates({ every: 1, unit: 'month', first_due: base }, base, 2)[1];
    openRepeatForm(null, { title: t.title, project_id: t.project_id, priority: t.priority, tags: t.tags, first_due: first, from_task_id: t.id });
  },
  'ui-menu': (el) => {
    const m = el.parentElement.querySelector('.ui-menu'); const open = m.hidden;
    if (open) document.querySelectorAll('.ui-menu:not([hidden])').forEach((x) => {
      x.hidden = true; const b = x.parentElement.querySelector('[data-act="ui-menu"]'); if (b) b.setAttribute('aria-expanded', 'false');
      if (x.closest('.site-pick')) S.cal.menu = false;
    });
    m.hidden = !open; el.setAttribute('aria-expanded', String(open));
    if (el.dataset.menu === 'sites') S.cal.menu = open; // keep the site list open while you tick sites
  },
  'cal-sites': (el) => { S.cal.off = el.dataset.on === '1' ? new Set() : new Set((S.tree.sites || []).map((s) => s.id)); S.cal.menu = true; saveCalSites(); renderMain(); },
  'cal-sites-only': (el) => { S.cal.off = new Set((S.tree.sites || []).map((s) => s.id).filter((i) => i !== +el.dataset.id)); S.cal.menu = true; saveCalSites(); renderMain(); },
  'ui-all': () => { saveUi(S.route.page, new Set()); document.querySelectorAll('#main [data-change="ui-toggle"]').forEach((c) => { c.checked = true; }); },
  'grp-by': (el) => { S.grp.by = el.dataset.key; if (S.grp.then === S.grp.by) S.grp.then = ''; S.grpCollapsed.clear(); saveGrp(); renderMain(); },
  'grp-toggle': (el) => { const k = el.dataset.key; if (S.grpCollapsed.has(k)) S.grpCollapsed.delete(k); else S.grpCollapsed.add(k); renderMain(); },
  'grp-all': (el) => {
    S.grpCollapsed.clear();
    if (el.dataset.open === '0') document.querySelectorAll('#main .grp-h.l1').forEach((h) => S.grpCollapsed.add(h.dataset.key));
    renderMain();
  },
  'qk-add': () => { const f = $('#modal form'); if (f && f.qaAdd) f.qaAdd(); },
  'qk-del': (el) => { const f = $('#modal form'); if (f && f.qaDel) f.qaDel(el.closest('.qk-row')); },
  'cal-nav': (el) => {
    const dir = +el.dataset.dir; const C = S.cal; const t = todayISO();
    if (!dir) C.anchor = t;
    else if (C.mode === 'week') C.anchor = addDays(C.anchor, 7 * dir);
    else { // month: land on the 1st, or on today when that month is the current one
      const a = parseISO(C.anchor); const first = isoOf(new Date(a.getFullYear(), a.getMonth() + dir, 1));
      C.anchor = first.slice(0, 7) === t.slice(0, 7) ? t : first;
    }
    renderMain();
  },
  'cal-mode': (el) => { S.cal.mode = el.dataset.mode; try { localStorage.setItem('td_cal_mode', S.cal.mode); } catch (_) { /* ignore */ } renderMain(); },
  'cal-pick': (el) => { S.cal.anchor = el.dataset.date; renderMain(); },
  'cal-add': (el) => openQuickAdd({ due: el.dataset.date }),
  'cal-week': (el) => { S.cal.anchor = el.dataset.date; S.cal.mode = 'week'; renderMain(); },
  'week-st': async (el) => {
    const cur = new Set((S.tree.settings || {}).week_statuses || []);
    if (cur.has(el.dataset.key)) cur.delete(el.dataset.key); else cur.add(el.dataset.key);
    await api('PATCH', '/settings', { week_statuses: STATUS_META.map((x) => x.key).filter((k) => cur.has(k)) });
    await refresh();
  },
  'week-over': async () => { await api('PATCH', '/settings', { week_overdue: !(S.tree.settings || {}).week_overdue }); await refresh(); },
  'week-copy': () => {
    if (!S.weekSum) return;
    const r = weekReport(wsView(S.weekSum));
    S.report = r;
    const m = $('#modal');
    m.innerHTML = `<div class="modal-card wide report-card"><h3>Copy for manager</h3>
      <p class="hint">“Copy table” pastes as a real table into Outlook, Teams or Word. “Copy as text” gives the | Site | Project | No. | Task | Status | version.</p>
      <div class="report-preview">${r.html.replace(/ style="[^"]*"/g, '')}</div>
      <div class="modal-actions"><button type="button" class="btn ghost" data-act="close-modal">Close</button>
        <button type="button" class="btn" data-act="report-copy" data-kind="text">Copy as text</button>
        <button type="button" class="btn primary" data-act="report-copy" data-kind="table">📋 Copy table</button></div></div>`;
    m.classList.remove('hidden');
  },
  'report-copy': async (el) => {
    const r = S.report; if (!r) return;
    try {
      if (el.dataset.kind === 'table' && window.ClipboardItem && navigator.clipboard.write) {
        await navigator.clipboard.write([new window.ClipboardItem({
          'text/html': new Blob([r.html], { type: 'text/html' }), 'text/plain': new Blob([r.text], { type: 'text/plain' }) })]);
      } else await navigator.clipboard.writeText(r.text);
      toast(el.dataset.kind === 'table' ? 'Table copied, paste it into your email or chat' : 'Text copied');
    } catch (_) { toast('Copy blocked by the browser, use “Copy as text” or select the text', true); }
  },
  'toggle-colpicker': () => { S.colPicker = !S.colPicker; renderMain(); },
  'col-add': (el) => { S.colAdd = S.colAdd === el.dataset.status ? null : el.dataset.status; renderMain(); },
  'st-del': (el) => {
    const key = el.dataset.key; const n = +el.dataset.n;
    const others = STATUS_META.filter((x) => x.key !== key);
    if (!n) return askConfirm(`Delete status “${stLabel(key)}”?`, async () => { await api('DELETE', `/statuses/${encodeURIComponent(key)}`); toast('Status deleted'); await refresh(); });
    modal(`Delete “${stLabel(key)}”`, `<p class="confirm-msg">${n} task(s) use this status. Move them to:</p>
      <label>Move to<select name="move_to">${opts(others.map((x) => [x.key, x.label]), (others[0] || {}).key)}</select></label>`,
    async (d) => { await api('DELETE', `/statuses/${encodeURIComponent(key)}?move_to=${encodeURIComponent(d.move_to)}`); toast(`Deleted, ${n} task(s) moved`); await refresh(); }, 'Delete & move', true);
  },
  'tpl-add': async () => { await api('POST', '/templates', { name: 'New template', subtasks: ['First step'] }); await refresh(); const i = [...document.querySelectorAll('.tpl-h input')].pop(); if (i) { i.focus(); i.select(); } },
  'tpl-del': (el) => askConfirm('Delete this checklist template? Existing tasks keep their subtasks.', async () => { await api('DELETE', `/templates/${el.dataset.id}`); toast('Template deleted'); await refresh(); }),
  'open-next': (el) => setHash(`#/project/${el.dataset.project}/task/${el.dataset.id}`),
  'close-drawer': () => closeDrawer(),
  'close-modal': () => closeModal(),
  'copy-text': async () => { try { await navigator.clipboard.writeText($('#modal pre').textContent); toast('Copied'); } catch (_) { toast('Copy blocked, select the text manually', true); } },
  'toggle-sidebar': () => document.body.classList.toggle('sb-open'),
  'toggle-site': (el) => { const id = +el.dataset.id; S.collapsed.has(id) ? S.collapsed.delete(id) : S.collapsed.add(id); saveCollapsed(); renderSidebar(); },
  'toggle-done': () => { S.showDone = !S.showDone; renderMain(); },
  'toggle-sub-notes': (el) => { const id = +el.dataset.id; S.openSubNotes.has(id) ? S.openSubNotes.delete(id) : S.openSubNotes.add(id); renderDrawer(S.route.task); },
  'new-site': () => modal('New site', `
      <label>Site / customer name<input name="name" required maxlength="120" placeholder="e.g. Acme Bank"></label>`,
    async (d) => { const r = await api('POST', '/sites', { name: d.name.trim() }); setHash(`#/site/${r.id}`); toast('Site created'); }),
  'new-project': (el) => {
    modal('New project', `
      <label>Project name<input name="name" required maxlength="200" placeholder="e.g. SIEM project"></label>
      <label>Project no.<input name="project_no" maxlength="60" placeholder="e.g. PRJ-2026-031"></label>
      <div class="two"><label>Start<input type="date" name="start_date"></label><label>Due<input type="date" name="due_date"></label></div>`,
    async (d) => {
      const body = { site_id: +el.dataset.site, name: d.name.trim() };
      if (d.project_no) body.project_no = d.project_no.trim();
      if (d.start_date) body.start_date = d.start_date;
      if (d.due_date) body.due_date = d.due_date;
      const r = await api('POST', '/projects', body);
      setHash(`#/project/${r.id}`); toast('Project created');
    });
  },
  'del-site': (el) => askConfirm('Delete this site with ALL its projects, tasks and notes?', async () => { await api('DELETE', `/sites/${el.dataset.id}`); setHash('#/dashboard'); toast('Site deleted'); }),
  'del-project': (el) => askConfirm('Delete this project with all its tasks and notes?', async () => {
    const p = S.tree.sites.find((s) => s.projects.some((x) => x.id === +el.dataset.id));
    await api('DELETE', `/projects/${el.dataset.id}`); setHash(p ? `#/site/${p.id}` : '#/dashboard'); toast('Project deleted');
  }),
  'del-task': (el) => askConfirm('Delete this task with its subtasks and notes?', async () => { await api('DELETE', `/tasks/${el.dataset.id}`); closeDrawer(); toast('Task deleted'); }),
  'del-sub': async (el) => { await api('DELETE', `/subtasks/${el.dataset.id}`); refresh({ drawer: true }); },
  'del-note': (el) => askConfirm('Delete this note?', async () => { await api('DELETE', `/notes/${el.dataset.id}`); refresh({ drawer: true }); }),
  'add-note': async (el) => {
    const ta = el.closest('.note-add').querySelector('textarea');
    const body = ta.value.trim();
    if (!body) { ta.focus(); return; }
    const [key, id] = el.dataset.owner.split(':');
    await api('POST', '/notes', { [key]: +id, body });
    ta.value = ''; updatePreviews(ta);
    toast('Note added');
    refresh({ drawer: true });
  },
  'export-md': (el) => download(`/projects/${el.dataset.id}/export.md`, slug(el.dataset.name) + '.md', 'text/markdown'),
  'export-json': () => download('/export.json', `taskdude-backup-${todayISO()}.json`, 'application/json'),
  'logout': async () => { await api('POST', '/logout'); showLogin(); },
};

const ENTER = {
  'card-add-sub': async (el) => {
    const title = el.value.trim(); if (!title) return;
    const tid = el.dataset.task;
    await api('POST', '/subtasks', { task_id: +tid, title });
    await refresh({ drawer: true });
    const n = $(`.si-add[data-task="${tid}"]`); if (n) n.focus();
  },
  'col-add-task': async (el) => {
    const title = el.value.trim(); if (!title) return;
    const tpl = $('#qa-tpl') ? $('#qa-tpl').value : '';
    await api('POST', '/tasks', { project_id: +el.dataset.project, title, status: el.dataset.status, ...(tpl ? { template_id: +tpl } : {}) });
    await refresh();
    const n = $('.bcol-add input'); if (n) n.focus();
  },
  'search': (el) => { const q = el.value.trim(); if (q.length >= 2) setHash('#/search?q=' + encodeURIComponent(q)); },
  'add-task': async (el) => {
    const title = el.value.trim(); if (!title) return;
    const tpl = $('#qa-tpl') ? $('#qa-tpl').value : '';
    await api('POST', '/tasks', { project_id: +el.dataset.project, title, ...(tpl ? { template_id: +tpl } : {}) });
    el.value = '';
    if (tpl) toast('Task added with checklist');
    await refresh();
    $('#quick-add') && $('#quick-add').focus();
  },
  'add-sub': async (el) => {
    const title = el.value.trim(); if (!title) return;
    await api('POST', '/subtasks', { task_id: +el.dataset.task, title });
    await refresh({ drawer: true });
    const n = $('#drawer .add-sub'); if (n) n.focus();
  },
};

async function onFieldChange(el) {
  const { kind, id, field } = el.dataset;
  let v = el.type === 'checkbox' ? el.checked : el.value;
  if (el.type === 'date' && !v) v = null;
  if (field === 'name' || field === 'title') { v = v.trim(); if (!v) { toast('Cannot be empty', true); refresh({ drawer: true }); return; } }
  await api('PATCH', `/${kind}/${id}`, { [field]: v });
  if (el.classList.contains('status-sel')) { el.dataset.st = v; paint(el.parentElement); }
  toast('Saved');
  await refresh(); // drawer is not re-rendered so focus/tab order inside it survives
}

/* ------------------------------------------------------------------ events */
document.addEventListener('click', async (e) => {
  if (S.colPicker && !e.target.closest('.col-picker')) { // click outside closes the column menu
    S.colPicker = false;
    const m = $('.col-menu'); if (m) m.remove();
  }
  if (!e.target.closest('.ui-pick')) { // click outside closes Show / hide and the site list
    S.cal.menu = false;
    document.querySelectorAll('.ui-menu:not([hidden])').forEach((m) => {
      m.hidden = true; const b = m.parentElement.querySelector('[data-act="ui-menu"]'); if (b) b.setAttribute('aria-expanded', 'false');
    });
  }
  if (e.target.closest('a.ext')) return; // link inside a note: let the browser open it (new tab), don't trigger the row's action
  const a = MEM && e.target.closest('a[href^="#/"]');
  if (a) { e.preventDefault(); setHash(a.getAttribute('href')); return; }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  // don't open the task when clicking the inline status select
  if (el.dataset.act === 'open-task' && e.target.closest('select, input, textarea, label, [data-noopen]')) return;
  const fn = ACTIONS[el.dataset.act];
  if (fn) { e.preventDefault(); try { await fn(el, e); } catch (_) { /* toast shown */ } }
});

document.addEventListener('change', async (e) => {
  const el = e.target.closest('[data-change]');
  if (!el) return;
  try {
    const ch = el.dataset.change;
    if (ch === 'attach-file') {
      const ta = el.closest('.note-add').querySelector('textarea');
      await attachTo(ta, el.files); el.value = ''; return;
    }
    if (ch === 'field') await onFieldChange(el);
    else if (ch === 'col-toggle' || ch === 'st-field') {
      const field = ch === 'col-toggle' ? 'on_board' : el.dataset.field;
      const v = el.type === 'checkbox' ? el.checked : el.value;
      if (field === 'label' && !String(v).trim()) { toast('Name cannot be empty', true); await refresh(); return; }
      await api('PATCH', `/statuses/${encodeURIComponent(el.dataset.key)}`, { [field]: v });
      toast('Saved');
      await refresh();
    } else if (ch === 'tpl-name') {
      if (!el.value.trim()) { toast('Name cannot be empty', true); await refresh(); return; }
      await api('PATCH', `/templates/${el.dataset.id}`, { name: el.value.trim() }); toast('Saved'); await loadTree();
    } else if (ch === 'tpl-subs') {
      await api('PATCH', `/templates/${el.dataset.id}`, { subtasks: el.value.split('\n') }); toast('Saved'); await refresh();
    } else if (ch === 'setting') {
      const v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? +el.value : el.value;
      if (el.type === 'number' && !(v >= 1 && v <= 90)) { toast('1 to 90 days', true); return; }
      await api('PATCH', '/settings', { [el.dataset.field]: v }); toast('Saved'); await refresh();
    } else if (ch === 'ui-toggle') {
      const off = uiOff(S.route.page);
      if (el.checked) off.delete(el.dataset.key); else off.add(el.dataset.key);
      await saveUi(S.route.page, off);
    } else if (ch === 'grp-then') {
      S.grp.then = el.value; S.grpCollapsed.clear(); saveGrp(); await renderMain();
    } else if (ch === 'grp-closed') {
      S.grp.closed = el.checked; saveGrp(); await renderMain();
    } else if (ch === 'cal-site-toggle') {
      const id = +el.dataset.id;
      if (el.checked) S.cal.off.delete(id); else S.cal.off.add(id);
      S.cal.menu = true; saveCalSites(); await renderMain();
    } else if (ch === 'week-status') {
      const keys = [...document.querySelectorAll('[data-change="week-status"]')].filter((x) => x.checked).map((x) => x.dataset.key);
      await api('PATCH', '/settings', { week_statuses: keys }); toast('Saved'); await refresh();
    }
    else if (ch === 'task-status') {
      await api('PATCH', `/tasks/${el.dataset.id}`, { status: el.value });
      toast(el.value === 'done' ? 'Done ✔' : 'Status: ' + stLabel(el.value));
      await refresh({ drawer: true });
    } else if (ch === 'sub-done') {
      await api('PATCH', `/subtasks/${el.dataset.id}`, { done: el.checked });
      await refresh({ drawer: true });
    }
  } catch (_) { /* toast shown */ }
});

document.addEventListener('keydown', async (e) => {
  const el = e.target;
  if (e.key === 'Enter' && !e.shiftKey && el.dataset && el.dataset.enter && ENTER[el.dataset.enter]) {
    e.preventDefault(); try { await ENTER[el.dataset.enter](el); } catch (_) { /* toast shown */ } return;
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && el.dataset && el.dataset.ctrlEnter) {
    e.preventDefault(); const btn = el.closest('.note-add').querySelector('[data-act=add-note]'); ACTIONS['add-note'](btn); return;
  }
  if (e.key === 'Enter' && el.classList && el.classList.contains('title-input')) { e.preventDefault(); el.blur(); return; }
  if (e.key === 'Escape') {
    if (!$('#modal').classList.contains('hidden')) { closeModal(); return; }
    if (S.colPicker) { S.colPicker = false; const m = $('.col-menu'); if (m) m.remove(); return; }
    if (S.route.task) { closeDrawer(); return; }
  }
  const typing = /INPUT|TEXTAREA|SELECT/.test(el.tagName);
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '/') { e.preventDefault(); $('#search').focus(); }
  if (e.key === 'n' && $('#quick-add')) { e.preventDefault(); $('#quick-add').focus(); }
  if (e.key === 'q' && $('#modal').classList.contains('hidden')) { e.preventDefault(); openQuickAdd(); }
});

/* ------------------------------------------------------------------ login + boot */
function showLogin() {
  $('#login').classList.remove('hidden');
  setTimeout(() => $('#login input').focus(), 30);
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = e.target.password.value;
  try {
    await api('POST', '/login', { password: pw });
    e.target.password.value = '';
    $('#login-err').textContent = '';
    $('#login').classList.add('hidden');
    render();
  } catch (err) { $('#login-err').textContent = err.message; }
});

window.addEventListener('hashchange', render);

// screenshots: paste (Ctrl+V) or drag & drop straight into any note box
document.addEventListener('paste', (e) => {
  const ta = e.target.closest && e.target.closest('textarea[data-ctrl-enter]');
  if (!ta || !e.clipboardData) return;
  const files = [...e.clipboardData.files];
  if (files.some((f) => f.type.startsWith('image/'))) { e.preventDefault(); attachTo(ta, files); }
});
document.addEventListener('dragover', (e) => {
  const ta = e.target.closest && e.target.closest('textarea[data-ctrl-enter]');
  if (ta && e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); ta.classList.add('drop'); }
});
document.addEventListener('dragleave', (e) => { if (e.target.classList) e.target.classList.remove('drop'); });
document.addEventListener('drop', (e) => {
  const ta = e.target.closest && e.target.closest('textarea[data-ctrl-enter]');
  if (!ta || !e.dataTransfer || !e.dataTransfer.files.length) return;
  e.preventDefault(); ta.classList.remove('drop'); attachTo(ta, e.dataTransfer.files);
});
document.addEventListener('input', (e) => { if (e.target.matches && e.target.matches('textarea[data-ctrl-enter]')) updatePreviews(e.target); });

(async function boot() {
  if (window.TD_MOCK) { $('#demo-banner').classList.remove('hidden'); document.body.classList.add('demo'); }
  try {
    const me = await api('GET', '/me');
    if (!me.auth) $('#logout-btn').style.display = 'none';
    render();
  } catch (_) { /* login shown */ }
})();
