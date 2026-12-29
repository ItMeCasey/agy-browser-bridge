# Store Listing & Publishing Guide — AGY Browser Bridge

## Listing Copy

- **Name:** `AGY Browser Bridge`
- **Version:** `2026.12.28`
- **Category:** Developer Tools / Productivity
- **Short description (≤132 chars):**
  `Connects your live browser profile to a local Antigravity MCP server over 127.0.0.1 with tab groups, input lock, and file uploads.`
- **Single-purpose statement (Chrome Web Store):**
  `Bridges the user’s local browser tabs to their own localhost (127.0.0.1) Model Context Protocol (MCP) server so a local AI coding agent can inspect pages, run UI checks, capture console/network errors, and upload user-specified files.`

### Full Description

**AGY Browser Bridge** links your real, signed-in Chrome or Firefox profile directly to your local Antigravity MCP server over `ws://127.0.0.1:8829` — no separate headless browser, no remote cloud relay, and no data leaving your machine.

**Key Features**
- **Local-only bridge:** connects strictly to `127.0.0.1` with optional shared-token auth (`AGY_CHROME_TOKEN`).
- **Real signed-in tabs:** list, open, navigate, close, and inspect tabs without losing your logins.
- **Unrestricted local file uploads:** upload files directly to `<input type="file">` via `DataTransfer` (with an optional `chrome.debugger` `DOM.setFileInputFiles` fallback on Chrome).
- **Stay in the background:** new tabs and screenshots run in the background by default so your active tab isn’t stolen.
- **Native Tab Groups (Chrome):** opened tabs are cleanly grouped under a colored **Antigravity** tab group, with optional per-session group titles and colors.
- **Accidental Input Lock:** controlled tabs display a subtle violet border and block accidental mouse/keyboard input while letting agent actions pass through (one-click **Unlock** anytime).
- **Developer telemetry & controls:** `snapshot`, `click`, `hover`, `press_key`, `select_option`, `fill`, `scroll`, `wait_for`, `screenshot`, `get_console_logs`, `get_network_errors`, `list_downloads`, `wait_for_download`, and `close_group`.

**Privacy**
Zero analytics, zero tracking, zero external servers. All settings remain in local browser storage and all commands run exclusively over `127.0.0.1`.

---

## Permission Justifications (for Reviewers)

| Permission | Justification |
|---|---|
| `tabs` | Required to list open tabs, open/close/navigate tabs, read tab URLs/titles, and capture screenshots when requested by the user’s local MCP server. |
| `tabGroups` *(Chrome)* | Places agent-opened tabs into a clearly labeled, colored `Antigravity` tab group (or custom per-session group) so users can visually distinguish and close them in one click. |
| `downloads` | Enables `list_downloads` and `wait_for_download` so the user’s local MCP workflow can locate files downloaded through a signed-in browser session. |
| `scripting` | Injects `content.js` and main-world console/network error capture on demand so the local MCP client can generate DOM snapshots, interact with pages, apply the accidental-input lock, and inspect console/fetch/XHR errors. |
| `storage` | Persists user-configurable settings locally (`serverUrl`, optional `authToken`, `lockControlledTabs`) and connection badge state across MV3 service worker restarts. |
| `alarms` | Periodically wakes the MV3 service worker to maintain/reconnect the local `127.0.0.1` WebSocket bridge when Chrome idles the worker. |
| `activeTab` | Grants temporary interaction access when invoked from the user’s active tab context. |
| `debugger` *(Chrome only)* | Optional fallback used only when explicitly requested for `DOM.setFileInputFiles` (sites that ignore synthetic `DataTransfer` uploads) or background-tab `Page.captureScreenshot` (so screenshots do not steal focus from the user’s active tab). Detached immediately after each command. |
| `<all_urls>` host permission | Required because the user decides which websites (including `localhost`, local dashboards, GitHub, CurseForge, or any web app they work on) their local MCP client interacts with. |

---

## Generated Assets

Run `python scripts/build-stores.py` to regenerate everything after edits:
- `extension/icons/icon-16.png`, `icon-48.png`, `icon-128.png`
- `store-assets/promo-440x280.png` (Chrome Web Store small promo tile)
- `store-assets/marquee-1400x560.png` (Chrome Web Store marquee tile)
- `store-assets/screenshot-1280x800.png` (Store screenshot #1)
- `dist/agy-browser-bridge-chrome-v2026.12.28.zip`
- `dist/agy-browser-bridge-firefox-v2026.12.28.zip`

---

## Step-by-Step Publishing Checklist

### A. Host your Privacy Policy
1. Publish `PRIVACY.md` at a public HTTPS URL (e.g. `https://itmecasey.com/agy-browser-bridge/privacy/`).
2. Add the local MCP server setup instructions to a public GitHub repo (recommended for store reviewers to verify how the local bridge works).

### B. Chrome Web Store
1. Sign up / open the **Chrome Web Store Developer Dashboard**: https://chrome.google.com/webstore/devconsole *(one-time \$5 registration fee if you don’t already have an account).*
2. Click **New Item** and upload `dist/agy-browser-bridge-chrome-v2026.12.28.zip`.
3. **Store listing tab:**
   - Paste the short & full descriptions above.
   - Upload `extension/icons/icon-128.png` (Store icon).
   - Upload `store-assets/screenshot-1280x800.png` (and optionally a live screenshot of the popup + purple tab group in action).
   - Upload `store-assets/promo-440x280.png` (Small promo tile) and `store-assets/marquee-1400x560.png` (Marquee promo tile).
   - Set category to **Developer Tools**.
4. **Privacy practices tab:**
   - Paste the **Single-purpose statement** above.
   - Fill in each **Permission justification** from the table above.
   - Answer **No** to remote code execution (all JS is bundled in the extension).
   - Select **Yes** only where appropriate for local processing disclosures, and check the certification boxes.
   - Paste your hosted **Privacy Policy URL**.
5. Click **Save Draft** → **Submit for Review**. *(Because `debugger` and `<all_urls>` are requested, expect a few days of manual review — include a brief note in the reviewer instructions explaining it connects strictly to `ws://127.0.0.1:8829`.)*

### C. Firefox Add-ons (AMO — Free)
1. Sign in to the **Firefox Add-on Developer Hub**: https://addons.mozilla.org/developers/
2. Click **Submit a New Add-on** → choose **On this site** (listed) or **On your own** (self-distributed signed `.xpi`).
3. Upload `dist/agy-browser-bridge-firefox-v2026.12.28.zip`.
   - When asked *“Does your add-on require source code submission?”* — select **No** (all JavaScript is unminified and human-readable).
4. Fill in the listing name, summary, description, category (**Developer Tools**), privacy policy URL, and upload `store-assets/screenshot-1280x800.png` + `extension/icons/icon-128.png`.
5. Submit for review (AMO usually approves clean unminified extensions within 1–3 days).
