# AGY Browser Bridge

![AGY Browser Bridge](store-assets/marquee-1400x560.png)

Connect your **live, signed-in Chrome or Firefox profile** directly to a local **Antigravity MCP server** over `ws://127.0.0.1:8829` — zero cloud relays, zero remote servers, and no workspace-root restriction on file uploads.

- **Firefox Add-ons:** https://addons.mozilla.org/en-US/firefox/addon/agy-browser-bridge/
- **Privacy Policy:** https://itmecasey.com/agy-browser-bridge/privacy/
- **Releases / Store Zips:** `dist/agy-browser-bridge-chrome-v2026.12.31.zip` and `dist/agy-browser-bridge-firefox-v2026.12.31.zip`
- **License:** MIT

## Quick Setup (Copy-Paste Prompt)

Paste this prompt into Antigravity (or any coding agent with shell access):

```text
Set up AGY Browser Bridge for me:
1. Add an `agy-chrome` entry to my Antigravity MCP config (`~/.gemini/config/mcp_config.json`) without overwriting existing servers:
   "agy-chrome": { "command": "npx", "args": ["-y", "agy-browser-bridge-mcp"] }
2. Optionally create `~/.gemini/config/rules/agy_browser_bridge.md` from https://raw.githubusercontent.com/ItMeCasey/agy-browser-bridge/main/rules/agy_browser_bridge.md so future sessions prefer it.
3. Refresh the `agy-chrome` MCP server if supported.
4. Guide me to install the browser extension from Firefox Add-ons (https://addons.mozilla.org/en-US/firefox/addon/agy-browser-bridge/), Chrome Web Store (pending review), or from the latest zip at https://github.com/ItMeCasey/agy-browser-bridge/releases/tag/v2026.12.31.
5. Once I confirm it's loaded, verify connectivity with `chrome_status`.
```

## Highlights

- **Local-only bridge:** binds strictly to `127.0.0.1:8829` (override with `AGY_CHROME_PORT`) with optional shared-token auth (`AGY_CHROME_TOKEN`).
- **Real signed-in browser:** uses your existing profile and cookies — no separate headless browser.
- **Unrestricted local file uploads:** reads local file bytes in Node.js and injects them into `<input type="file">` via `DataTransfer` (with optional `useDebugger: true` `DOM.setFileInputFiles` fallback on Chrome).
- **Stays in the background:** `open_tab` and `screenshot` default to `active: false` / `activate: false` so your active tab is never stolen.
- **Native Tab Groups (Chrome):** opens tabs inside a colored **Antigravity** tab group (`groupTitle` / `groupColor` supported for parallel sessions).
- **Accidental Input Lock:** blocks real user mouse/keyboard events (`event.isTrusted === true`) inside controlled tabs while letting agent synthetic events pass through, with a one-click **Unlock** pill.
- **CSP-safe telemetry:** main-world console log and failed `fetch`/`XHR` capture via `chrome.scripting.executeScript`.
- **Auto-retry on port collision:** if `127.0.0.1:8829` is briefly busy during a restart (`EADDRINUSE`), the server retries every second automatically.
- **Multi-client sharing (Primary / Peer broker):** run Antigravity, Claude Code, and multiple parallel sessions against the same live Chrome/Firefox extension simultaneously — the first process binds `127.0.0.1:8829` as `primary`, and extra instances automatically attach as `peer` clients (`?role=client`) and auto-promote if the primary exits.

## Manual Setup

### 1. Add the MCP server (`npx`)
Add to `~/.gemini/config/mcp_config.json`:
```json
{
  "mcpServers": {
    "agy-chrome": {
      "command": "npx",
      "args": ["-y", "agy-browser-bridge-mcp"]
    }
  }
}
```

Or run locally from source:
```bash
git clone https://github.com/ItMeCasey/agy-browser-bridge.git
cd agy-browser-bridge/server
npm install
```

### 2. Install the Browser Extension
- **Chrome:** open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `extension/` (or install `dist/agy-browser-bridge-chrome-v2026.12.31.zip`).
- **Firefox:** install directly from [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/agy-browser-bridge/) (or load `dist/agy-browser-bridge-firefox-v2026.12.31.zip` / `extension/manifest.firefox.json` via `about:debugging#/runtime/this-firefox`).

### 3. Optional: Windows Native Messaging Host
See `native-host/install.ps1` if you want Chrome to connect over native messaging instead of direct WebSocket.

## Tools (21)

| Tool | Description |
|---|---|
| `chrome_status` | Bridge connection state, `bridgeListening`, and `bridgeError` |
| `list_tabs` | List open tabs |
| `open_tab` | Open a background tab inside a colored tab group (auto-locked by default) |
| `close_tab` | Close a single tab |
| `close_group` | Close every tab inside a tab group by title |
| `navigate` | Navigate a tab and wait for load |
| `snapshot` | Interactive element snapshot (`e1`, `e2` refs, `<input type="file">`, `<select>` options) + text excerpt |
| `click` | Click by `ref` or CSS `selector` |
| `hover` | Dispatch pointer/mouse hover events |
| `press_key` | Dispatch keyboard events (`Enter`, `Escape`, `Tab`, etc.) |
| `select_option` | Select an option in a native `<select>` by value, label, or index |
| `fill` | Fill input/textarea/select/contenteditable (React-compatible) |
| `paste` | Paste multi-line plain text into textareas and rich editors |
| `scroll` | Scroll window or element |
| `wait_for` | Wait for a CSS selector, text substring, or URL substring |
| `set_tab_lock` | Lock or unlock a tab against accidental manual mouse/keyboard input |
| `upload_file` | Upload local file(s) from any readable path via `DataTransfer` (or `useDebugger: true` on Chrome) |
| `screenshot` | Capture tab PNG/JPEG without stealing focus (background tabs use `chrome.debugger` on Chrome) |
| `get_console_logs` | Read captured console logs and uncaught JS errors |
| `get_network_errors` | Read captured failed `fetch`/`XHR` requests (status 0 or >= 400) |
| `list_downloads` | List recent browser downloads with local paths |
| `wait_for_download` | Wait for a download to complete and return its local path |

## Rebuilding Store Packages

```bash
python scripts/build-stores.py
```

Generates `dist/agy-browser-bridge-chrome-v2026.12.31.zip` and `dist/agy-browser-bridge-firefox-v2026.12.31.zip`.

## Repository Layout

- `extension/` — Shared Chrome/Firefox MV3 extension (`manifest.json`, `manifest.firefox.json`, `service-worker.js`, `content.js`, `popup.html`, `popup.js`, `icons/`)
- `server/` — Node.js MCP stdio server + `127.0.0.1:8829` WebSocket bridge
- `native-host/` — Optional Windows Native Messaging host + PowerShell installer
- `rules/` — Optional Antigravity routing rule (`agy_browser_bridge.md`)
- `scripts/` — Store packaging script (`build-stores.py`)
- `store-assets/` — Icons, promo tiles, store screenshot, and hosted privacy HTML
- `dist/` — Packaged Chrome and Firefox `.zip` builds
- `PRIVACY.md` & `STORE_LISTING.md` — Store review copy and permission justifications
