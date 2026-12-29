# Privacy Policy — AGY Browser Bridge

**Effective Date:** December 28, 2026  
**Publisher:** ItMeCasey Studios (`https://itmecasey.com`)  
**Contact:** `support@itmecasey.com`

## Overview

AGY Browser Bridge connects your browser directly to a **local Model Context Protocol (MCP) server running on your own computer** (`ws://127.0.0.1:<port>`).

## Data Collection & Transmission

- **No external servers.** The extension only communicates over localhost (`127.0.0.1`) with the local MCP bridge configured by the user.
- **No analytics, telemetry, or tracking.** We do not collect, log, sell, or share any browsing history, page contents, credentials, downloads, or personal data.
- **No third-party advertising or data brokers.**
- **Local storage only.** Extension settings (WebSocket URL, optional shared token, and tab-lock toggle) are stored locally in `chrome.storage.local` / `browser.storage.local` and never leave your machine.

## User Control & Permissions

- Page inspection, interaction, screenshot capture, download listing, and file upload actions occur **only** when explicitly invoked by your local MCP client.
- You can disconnect, change the target port/token, disable tab locking, or uninstall the extension at any time.
- Tabs opened by the bridge are visually grouped under an **Antigravity** tab group (Chrome) and locked against accidental manual input by default (with a one-click **Unlock** button).

## Changes

Any updates to this policy will be published at this URL with an updated effective date.
