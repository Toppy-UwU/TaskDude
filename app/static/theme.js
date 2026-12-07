'use strict';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Podch and TaskDude contributors
/* Runs in <head> before first paint so there is no light/dark flash.
   Preference comes from Settings (server) and is cached in localStorage. */
(function () {
  const root = document.documentElement;
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let pref = 'system';
  function resolve() { return pref === 'system' ? (mq && mq.matches ? 'dark' : 'light') : pref; }
  window.TD_applyTheme = function (theme, accent) {
    if (theme) pref = theme;
    root.dataset.theme = resolve();
    if (accent) root.dataset.accent = accent;
    try {
      if (theme) localStorage.setItem('td_theme', theme);
      if (accent) localStorage.setItem('td_accent', accent);
    } catch (_) { /* storage blocked */ }
  };
  let t = 'system'; let a = 'teal';
  try { t = localStorage.getItem('td_theme') || t; a = localStorage.getItem('td_accent') || a; } catch (_) { /* ignore */ }
  window.TD_applyTheme(t, a);
  if (mq && mq.addEventListener) mq.addEventListener('change', () => { if (pref === 'system') root.dataset.theme = resolve(); });
})();
