# Contributing

Thanks for your interest! TaskDude stays small on purpose: no frontend framework, no build step, few dependencies.

## Dev setup
```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.lock
TASKDUDE_DB=./data/dev.db TASKDUDE_PASSWORD=dev TASKDUDE_SEED_DEMO=1 \
  uvicorn app.main:app --reload --host 127.0.0.1 --port 8080
```

## Guidelines
- Keep the strict CSP working: no inline `<script>`, no `style="..."` attributes, no `on*=` handlers.
  Set dynamic styles through CSSOM (`el.style.setProperty`).
- Escape every user value with `esc()` before it goes into an HTML string.
- SQL: parameters only; never format user input into a query.
- New settings go in `DEFAULT_SETTINGS` + `SettingsIn` (backend) and the Settings page (frontend).
- If you change an API, update `demo/mock-api.js` too and rebuild the demo: `python demo/build_demo.py`.
- New files start with an SPDX header: `SPDX-License-Identifier: MIT`.

By contributing, you agree your contributions are licensed under the MIT License.
