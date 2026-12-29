#!/usr/bin/env node
// Optional Windows Native Messaging host for AGY Chrome Bridge.
// Reads length-prefixed JSON from Chrome (stdin) and forwards it to the local
// AGY Chrome Bridge WebSocket server (ws://127.0.0.1:8829) — and back — so the
// extension itself never hits ERR_CONNECTION_REFUSED when Antigravity is closed.
//
// Usage:
//   Run native-host\install.ps1 -ExtensionId <your-chrome-extension-id>
//   (requires chrome.runtime.connectNative('com.itmecasey.agy_chrome') in the extension)

import WebSocket from '../server/node_modules/ws/index.js';

const PORT = Number(process.env.AGY_CHROME_PORT || 8829);
const TOKEN = process.env.AGY_CHROME_TOKEN || '';
const WS_URL = TOKEN
  ? `ws://127.0.0.1:${PORT}/?token=${encodeURIComponent(TOKEN)}`
  : `ws://127.0.0.1:${PORT}`;

function sendToChrome(obj) {
  const json = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  process.stdout.write(Buffer.concat([header, json]));
}

let ws = null;
let reconnectTimer = null;

function connectWs() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const socket = new WebSocket(WS_URL, {
    origin: 'chrome-extension://native-host',
  });
  ws = socket;

  socket.on('open', () => {
    sendToChrome({ type: 'bridge_status', connected: true, endpoint: WS_URL });
  });

  socket.on('message', (data) => {
    try {
      sendToChrome(JSON.parse(data.toString('utf8')));
    } catch {
      // ignore malformed frames
    }
  });

  socket.on('close', () => {
    if (ws === socket) ws = null;
    sendToChrome({ type: 'bridge_status', connected: false, endpoint: WS_URL });
    if (!reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectWs();
      }, 2000);
    }
  });

  socket.on('error', () => {
    // quiet — avoid noisy logs when MCP server is offline
  });
}

let inputBuf = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  inputBuf = Buffer.concat([inputBuf, chunk]);
  while (inputBuf.length >= 4) {
    const len = inputBuf.readUInt32LE(0);
    if (inputBuf.length < 4 + len) break;
    const payload = inputBuf.slice(4, 4 + len).toString('utf8');
    inputBuf = inputBuf.slice(4 + len);
    try {
      const msg = JSON.parse(payload);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
      } else {
        sendToChrome({
          id: msg.id,
          ok: false,
          error: 'AGY Chrome Bridge MCP server is not running',
        });
      }
    } catch {
      // ignore invalid JSON
    }
  }
});

process.stdin.on('end', () => {
  try {
    ws?.close();
  } catch {
    // ignore
  }
  process.exit(0);
});

connectWs();
