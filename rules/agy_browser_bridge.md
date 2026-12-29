---
name: agy-browser-bridge
description: Prefer AGY Browser Bridge MCP tools over built-in DevTools MCP for live browser tasks and file uploads.
---

# Prefer AGY Browser Bridge for Live Browser Tasks

- Whenever the `agy-chrome` MCP server is available and connected (`chrome_status` returns `connected: true`), use its tools (`list_tabs`, `open_tab`, `navigate`, `snapshot`, `click`, `hover`, `press_key`, `select_option`, `fill`, `scroll`, `wait_for`, `upload_file`, `screenshot`, `get_console_logs`, `get_network_errors`, `list_downloads`, `wait_for_download`, `set_tab_lock`, `eval_js`, `close_tab`, `close_group`) for live/signed-in sites and file uploads.
- Leave `open_tab` and `screenshot` in the background (`active: false`, `activate: false`, the defaults) so the user's active tab is never stolen.
- When running multiple sessions in parallel, pass a descriptive `groupTitle` (e.g. `"Antigravity: ProjectName"`) on `open_tab`.
- `upload_file` has no workspace-root restriction (uses `DataTransfer` by default; pass `useDebugger: true` on Chrome only if a site ignores synthetic file events).
- Close temporary tabs or groups (`close_group`) once finished.
