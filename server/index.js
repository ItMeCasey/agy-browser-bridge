#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';

const HOST = '127.0.0.1';
const PORT = Number(process.env.AGY_CHROME_PORT || 8829);
const TOKEN = process.env.AGY_CHROME_TOKEN || '';
const REQUEST_TIMEOUT_MS = Number(process.env.AGY_CHROME_TIMEOUT_MS || 20000);

const MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.zip': 'application/zip',
  '.jar': 'application/java-archive',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.xml': 'application/xml',
};

function guessMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

// --- WebSocket Bridge State (Primary / Peer multi-client broker) ---
let wss = null;
let role = 'starting'; // 'starting' | 'primary' | 'peer'
let bridgeListening = false;
let bridgeError = null;
let bridgeRetryTimer = null;
let extensionSocket = null;
let extensionInfo = null;
let lastSeenAt = 0;
let peerSocket = null;
const peerSockets = new Set();
let nextReqId = 1;
const pending = new Map();

function rejectAllPending(reason) {
  for (const [id, entry] of pending.entries()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
    pending.delete(id);
  }
}

function scheduleBridgeRetry(delayMs = 1000) {
  if (bridgeRetryTimer) return;
  bridgeRetryTimer = setTimeout(() => {
    bridgeRetryTimer = null;
    startWebSocketServer();
  }, delayMs);
}

function getLocalStatus() {
  return {
    connected: Boolean(extensionSocket && extensionSocket.readyState === WebSocket.OPEN),
    mode: role,
    bridgeListening,
    bridgeError,
    peerCount: peerSockets.size,
    endpoint: `ws://${HOST}:${PORT}`,
    tokenRequired: Boolean(TOKEN),
    lastSeenAt: lastSeenAt ? new Date(lastSeenAt).toISOString() : null,
    extensionInfo,
  };
}

function connectAsPeer() {
  if (peerSocket && (peerSocket.readyState === WebSocket.OPEN || peerSocket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const peerUrl = new URL(`ws://${HOST}:${PORT}/`);
  peerUrl.searchParams.set('role', 'client');
  if (TOKEN) peerUrl.searchParams.set('token', TOKEN);

  role = 'peer';
  const sock = new WebSocket(peerUrl.toString());
  peerSocket = sock;

  sock.on('open', () => {
    bridgeError = null;
    process.stderr.write(`[agy-chrome-bridge] Connected as peer client to ws://${HOST}:${PORT}\n`);
  });

  sock.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString('utf8'));
    } catch {
      return;
    }
    if (typeof msg?.id === 'number' && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || 'Bridge action failed'));
      }
    }
  });

  sock.on('close', () => {
    if (peerSocket === sock) {
      peerSocket = null;
      rejectAllPending('Primary bridge disconnected');
      scheduleBridgeRetry(500);
    }
  });

  sock.on('error', (err) => {
    bridgeError = err.code ? `${err.code}: ${err.message}` : err.message;
  });
}

function startWebSocketServer() {
  if (wss) {
    try {
      wss.close();
    } catch {
      // ignore
    }
    wss = null;
  }

  bridgeListening = false;
  const serverWs = new WebSocketServer({
    host: HOST,
    port: PORT,
    maxPayload: 64 * 1024 * 1024, // 64 MB for file uploads / screenshots
    verifyClient: ({ req, origin }) => {
      if (origin && !origin.startsWith('chrome-extension://')) {
        return false;
      }
      if (TOKEN) {
        const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
        if (url.searchParams.get('token') !== TOKEN) {
          return false;
        }
      }
      return true;
    },
  });
  wss = serverWs;

  serverWs.on('listening', () => {
    role = 'primary';
    bridgeListening = true;
    bridgeError = null;
    process.stderr.write(`[agy-chrome-bridge] Primary bridge listening on ws://${HOST}:${PORT}\n`);
  });

  serverWs.on('connection', (socket, req) => {
    const reqUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    if (reqUrl.searchParams.get('role') === 'client') {
      peerSockets.add(socket);
      process.stderr.write(`[agy-chrome-bridge] Peer MCP client connected (${peerSockets.size} total)\n`);

      socket.on('message', async (data) => {
        let msg;
        try {
          msg = JSON.parse(data.toString('utf8'));
        } catch {
          return;
        }
        if (typeof msg?.id !== 'number' || !msg?.action) return;
        try {
          const result =
            msg.action === 'chrome_status'
              ? getLocalStatus()
              : await sendCommand(msg.action, msg.params || {}, msg.timeoutMs || REQUEST_TIMEOUT_MS);
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ id: msg.id, ok: true, result }));
          }
        } catch (err) {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ id: msg.id, ok: false, error: String(err?.message || err) }));
          }
        }
      });

      socket.on('close', () => {
        peerSockets.delete(socket);
        process.stderr.write(`[agy-chrome-bridge] Peer MCP client disconnected (${peerSockets.size} total)\n`);
      });

      socket.on('error', () => {
        peerSockets.delete(socket);
      });
      return;
    }

    // Chrome extension connection
    if (extensionSocket && extensionSocket !== socket) {
      try {
        extensionSocket.close(1000, 'Replaced by newer extension connection');
      } catch {
        // ignore
      }
      rejectAllPending('Extension reconnected');
    }

    extensionSocket = socket;
    lastSeenAt = Date.now();
    process.stderr.write(`[agy-chrome-bridge] Extension connected on ws://${HOST}:${PORT}\n`);

    socket.on('message', (data) => {
      lastSeenAt = Date.now();
      let msg;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }

      if (msg?.type === 'hello') {
        extensionInfo = {
          extensionVersion: msg.extensionVersion,
          userAgent: msg.userAgent,
        };
        return;
      }

      if (typeof msg?.id === 'number' && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error || 'Extension action failed'));
        }
      }
    });

    socket.on('close', () => {
      if (extensionSocket === socket) {
        extensionSocket = null;
        extensionInfo = null;
        rejectAllPending('Chrome extension disconnected');
        process.stderr.write('[agy-chrome-bridge] Extension disconnected\n');
      }
    });

    socket.on('error', (err) => {
      process.stderr.write(`[agy-chrome-bridge] WebSocket error: ${err.message}\n`);
    });
  });

  serverWs.on('error', (err) => {
    bridgeListening = false;
    if (err.code === 'EADDRINUSE') {
      // Another MCP instance (e.g. Antigravity or Claude Code) already owns 8829:
      // attach to it as a peer client so both share the live Chrome connection!
      bridgeError = null;
      connectAsPeer();
      return;
    }
    bridgeError = err.code ? `${err.code}: ${err.message}` : err.message;
    process.stderr.write(`[agy-chrome-bridge] Bridge server error on ${HOST}:${PORT}: ${bridgeError}\n`);
  });
}

startWebSocketServer();

async function sendCommand(action, params = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const target = role === 'peer' ? peerSocket : extensionSocket;
  if (!target || target.readyState !== WebSocket.OPEN) {
    if (role === 'peer') {
      throw new Error(
        `Peer bridge is not connected to primary on ws://${HOST}:${PORT}. Retrying automatically.`
      );
    }
    throw new Error(
      `AGY Chrome Bridge extension is not connected to ws://${HOST}:${PORT}. ` +
        `Load the unpacked extension from H:\\Minecraft Projects\\agy-chrome-bridge\\extension in Chrome.`
    );
  }

  const id = nextReqId++;
  const payload =
    role === 'peer' ? { id, action, params, timeoutMs } : { id, action, params };
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for "${action}"`));
    }, timeoutMs);

    pending.set(id, { resolve, reject, timer });
    target.send(JSON.stringify(payload), (err) => {
      if (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  });

  if (result && typeof result === 'object' && result.ok === false) {
    throw new Error(result.error || `Action "${action}" failed`);
  }
  return result;
}

function asJsonText(obj) {
  return {
    content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }],
  };
}

function asErrorText(err) {
  return {
    isError: true,
    content: [{ type: 'text', text: String(err?.message || err) }],
  };
}

// --- MCP Server ---
const server = new McpServer({
  name: 'agy-chrome-bridge',
  version: '2026.12.31',
});

server.tool(
  'chrome_status',
  'Check whether the AGY Chrome Bridge extension is connected to this MCP server.',
  {},
  async () => {
    if (role === 'peer') {
      try {
        const primaryStatus = await sendCommand('chrome_status', {}, 5000);
        return asJsonText({ ...primaryStatus, mode: 'peer', bridgeListening: false });
      } catch (err) {
        return asJsonText({
          connected: false,
          mode: 'peer',
          bridgeListening: false,
          bridgeError: String(err?.message || err),
          endpoint: `ws://${HOST}:${PORT}`,
          tokenRequired: Boolean(TOKEN),
          lastSeenAt: null,
          extensionInfo: null,
        });
      }
    }
    return asJsonText(getLocalStatus());
  }
);

server.tool(
  'list_tabs',
  'List all open tabs in the user’s live Chrome browser.',
  {},
  async () => {
    try {
      const tabs = await sendCommand('list_tabs');
      return asJsonText(tabs);
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'open_tab',
  'Open a new tab in the user’s live Chrome browser (in the background by default, grouped under Antigravity).',
  {
    url: z.string().optional().describe('URL to open'),
    active: z.boolean().optional().default(false).describe('Focus the new tab (defaults to false so your current tab stays in front)'),
    waitForLoad: z.boolean().optional().default(true).describe('Wait for page load complete'),
    group: z.boolean().optional().default(true).describe('Place tab inside an Antigravity tab group'),
    groupTitle: z.string().optional().describe('Custom tab group title (e.g. "Antigravity: ModJS") for session isolation'),
    groupColor: z
      .enum(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'])
      .optional()
      .describe('Tab group color (defaults to purple)'),
    lock: z.boolean().optional().default(true).describe('Block accidental manual input inside the opened tab (agent synthetic events still work)'),
  },
  async ({ url, active, waitForLoad, group, groupTitle, groupColor, lock }) => {
    try {
      const tab = await sendCommand('open_tab', {
        url,
        active,
        waitForLoad,
        group,
        groupTitle,
        groupColor,
        lock,
      });
      return asJsonText(tab);
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'close_tab',
  'Close a tab by tabId (or the active tab if omitted).',
  {
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ tabId }) => {
    try {
      return asJsonText(await sendCommand('close_tab', { tabId }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'close_group',
  'Close every tab inside a Chrome tab group by title (defaults to "Antigravity").',
  {
    groupTitle: z.string().optional().default('Antigravity').describe('Exact tab group title to close'),
  },
  async ({ groupTitle }) => {
    try {
      return asJsonText(await sendCommand('close_group', { groupTitle }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'list_downloads',
  'List recent Chrome downloads with their local file paths, status, and sizes.',
  {
    limit: z.number().optional().default(20),
    state: z.enum(['in_progress', 'interrupted', 'complete']).optional(),
    filenameRegex: z.string().optional().describe('Optional regex filter on filename'),
  },
  async ({ limit, state, filenameRegex }) => {
    try {
      return asJsonText(await sendCommand('list_downloads', { limit, state, filenameRegex }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'wait_for_download',
  'Wait for a Chrome download to complete (or fail) and return its local file path.',
  {
    filenameRegex: z.string().optional().describe('Optional regex filter on filename'),
    startedAfterMs: z.number().optional().describe('Only match downloads started after this epoch ms (defaults to 5s ago)'),
    timeoutMs: z.number().optional().default(30000),
  },
  async ({ filenameRegex, startedAfterMs, timeoutMs }) => {
    try {
      return asJsonText(
        await sendCommand(
          'wait_for_download',
          { filenameRegex, startedAfterMs, timeoutMs },
          (timeoutMs || 30000) + 5000
        )
      );
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'navigate',
  'Navigate an existing Chrome tab to a URL and wait for load.',
  {
    url: z.string().describe('Target URL'),
    tabId: z.number().optional().describe('Tab ID from list_tabs (defaults to active tab)'),
    activate: z.boolean().optional().default(false).describe('Focus the tab and window'),
    waitForLoad: z.boolean().optional().default(true).describe('Wait for page load complete'),
  },
  async ({ url, tabId, activate, waitForLoad }) => {
    try {
      return asJsonText(await sendCommand('navigate', { url, tabId, activate, waitForLoad }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'snapshot',
  'Inspect the current page: returns interactive elements (including <input type="file">) with stable ref IDs plus a visible text excerpt.',
  {
    tabId: z.number().optional().describe('Tab ID from list_tabs (defaults to active tab)'),
    maxElements: z.number().optional().default(150),
    maxTextChars: z.number().optional().default(4000),
  },
  async ({ tabId, maxElements, maxTextChars }) => {
    try {
      return asJsonText(await sendCommand('snapshot', { tabId, maxElements, maxTextChars }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'click',
  'Click an element by ref (from snapshot) or CSS selector.',
  {
    ref: z.string().optional().describe('Element ref from snapshot, e.g. e3'),
    selector: z.string().optional().describe('CSS selector fallback'),
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ ref, selector, tabId }) => {
    try {
      return asJsonText(await sendCommand('click', { ref, selector, tabId }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'hover',
  'Hover over an element by ref or CSS selector (dispatches pointer/mouse enter/over/move events).',
  {
    ref: z.string().optional().describe('Element ref from snapshot'),
    selector: z.string().optional().describe('CSS selector fallback'),
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ ref, selector, tabId }) => {
    try {
      return asJsonText(await sendCommand('hover', { ref, selector, tabId }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'press_key',
  'Dispatch a keyboard event (e.g. Enter, Escape, Tab, ArrowDown) on an element or the currently focused element.',
  {
    key: z.string().describe('KeyboardEvent.key value, e.g. "Enter", "Escape", "Tab"'),
    code: z.string().optional().describe('Optional KeyboardEvent.code'),
    ctrlKey: z.boolean().optional().default(false),
    shiftKey: z.boolean().optional().default(false),
    altKey: z.boolean().optional().default(false),
    metaKey: z.boolean().optional().default(false),
    ref: z.string().optional().describe('Optional element ref'),
    selector: z.string().optional().describe('Optional CSS selector'),
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ key, code, ctrlKey, shiftKey, altKey, metaKey, ref, selector, tabId }) => {
    try {
      return asJsonText(
        await sendCommand('press_key', { key, code, ctrlKey, shiftKey, altKey, metaKey, ref, selector, tabId })
      );
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'select_option',
  'Select an option in a native <select> dropdown by value, visible label, or index.',
  {
    ref: z.string().optional().describe('Element ref from snapshot'),
    selector: z.string().optional().describe('CSS selector for <select>'),
    value: z.string().optional().describe('Option value attribute'),
    label: z.string().optional().describe('Option visible text'),
    index: z.number().optional().describe('Zero-based option index'),
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ ref, selector, value, label, index, tabId }) => {
    try {
      return asJsonText(
        await sendCommand('select_option', { ref, selector, value, label, index, tabId })
      );
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'set_tab_lock',
  'Lock or unlock a Chrome tab against accidental manual mouse/keyboard input (agent synthetic events still pass through).',
  {
    locked: z.boolean().describe('true to block manual user input, false to unlock'),
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ locked, tabId }) => {
    try {
      return asJsonText(await sendCommand('set_tab_lock', { locked, tabId }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'wait_for',
  'Wait until a CSS selector appears, visible text is present, or the URL contains a substring.',
  {
    selector: z.string().optional().describe('CSS selector to wait for'),
    text: z.string().optional().describe('Visible text substring to wait for'),
    urlIncludes: z.string().optional().describe('URL substring to wait for'),
    timeoutMs: z.number().optional().default(10000).describe('Max wait time in milliseconds'),
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ selector, text, urlIncludes, timeoutMs, tabId }) => {
    try {
      return asJsonText(
        await sendCommand('wait_for', { selector, text, urlIncludes, timeoutMs, tabId }, (timeoutMs || 10000) + 5000)
      );
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'get_console_logs',
  'Read captured console logs and uncaught JS errors from a tab (starts capturing once the extension first touches the tab).',
  {
    level: z.enum(['error', 'warn', 'info', 'log']).optional().describe('Filter by console level'),
    clear: z.boolean().optional().default(false).describe('Clear buffered logs after reading'),
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ level, clear, tabId }) => {
    try {
      return asJsonText(await sendCommand('get_console_logs', { level, clear, tabId }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'get_network_errors',
  'Read captured failed fetch/XHR requests (status 0 or >= 400) from a tab.',
  {
    clear: z.boolean().optional().default(false).describe('Clear buffered network errors after reading'),
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ clear, tabId }) => {
    try {
      return asJsonText(await sendCommand('get_network_errors', { clear, tabId }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'fill',
  'Fill an input, textarea, select, or contenteditable element by ref or CSS selector.',
  {
    value: z.string().describe('Value to enter'),
    ref: z.string().optional().describe('Element ref from snapshot'),
    selector: z.string().optional().describe('CSS selector fallback'),
    submit: z.boolean().optional().default(false).describe('Submit parent form or press Enter'),
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ value, ref, selector, submit, tabId }) => {
    try {
      return asJsonText(await sendCommand('fill', { value, ref, selector, submit, tabId }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'paste',
  'Paste plain text into a textarea or rich editor (contenteditable), keeping line breaks. Use this instead of fill for multi-line text in ProseMirror/Tiptap editors.',
  {
    value: z.string().describe('Plain text to paste'),
    ref: z.string().optional().describe('Element ref from snapshot'),
    selector: z.string().optional().describe('CSS selector fallback'),
    replace: z.boolean().optional().default(true).describe('Replace the current content (default) instead of pasting at the cursor'),
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ value, ref, selector, replace, tabId }) => {
    try {
      return asJsonText(await sendCommand('paste', { value, ref, selector, replace, tabId }));
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'scroll',
  'Scroll the page or a specific element.',
  {
    deltaX: z.number().optional().default(0),
    deltaY: z.number().optional().default(600),
    position: z.enum(['top', 'bottom']).optional(),
    ref: z.string().optional(),
    selector: z.string().optional(),
    tabId: z.number().optional(),
  },
  async ({ deltaX, deltaY, position, ref, selector, tabId }) => {
    try {
      return asJsonText(
        await sendCommand('scroll', { deltaX, deltaY, position, ref, selector, tabId })
      );
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'upload_file',
  'Upload one or more local files into an <input type="file"> with NO workspace-root restriction. Uses DataTransfer by default (no DevTools banner), or optional chrome.debugger DOM.setFileInputFiles fallback if useDebugger is true.',
  {
    filePaths: z.array(z.string()).min(1).describe('Absolute local path(s) to upload'),
    ref: z.string().optional().describe('Element ref from snapshot'),
    selector: z.string().optional().describe('CSS selector for <input type="file">'),
    useDebugger: z
      .boolean()
      .optional()
      .default(false)
      .describe('If true, attach chrome.debugger briefly to run DOM.setFileInputFiles instead of DataTransfer'),
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
  },
  async ({ filePaths, ref, selector, useDebugger, tabId }) => {
    try {
      if (useDebugger) {
        return asJsonText(
          await sendCommand('upload_file', {
            filePaths,
            ref,
            selector,
            useDebugger: true,
            tabId,
          })
        );
      }

      const files = [];
      for (const fp of filePaths) {
        const stat = await fs.stat(fp);
        if (!stat.isFile()) {
          throw new Error(`Not a file: ${fp}`);
        }
        const buffer = await fs.readFile(fp);
        files.push({
          name: path.basename(fp),
          mimeType: guessMimeType(fp),
          lastModified: Math.floor(stat.mtimeMs),
          base64: buffer.toString('base64'),
        });
      }

      return asJsonText(
        await sendCommand('upload_file', {
          files,
          ref,
          selector,
          useDebugger: false,
          tabId,
        }, 60000)
      );
    } catch (err) {
      return asErrorText(err);
    }
  }
);

server.tool(
  'screenshot',
  'Capture a screenshot of the visible area of a Chrome tab.',
  {
    tabId: z.number().optional().describe('Tab ID from list_tabs'),
    format: z.enum(['png', 'jpeg']).optional().default('png'),
    activate: z.boolean().optional().default(false).describe('Bring the tab to front before capturing (defaults to false; background tabs are captured without stealing focus)'),
    savePath: z.string().optional().describe('Optional local file path to save the screenshot'),
  },
  async ({ tabId, format, activate, savePath }) => {
    try {
      const res = await sendCommand('screenshot', { tabId, format, activate });
      const dataUrl = res.dataUrl || '';
      const prefix = `data:image/${format};base64,`;
      const base64 = dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : dataUrl;

      if (savePath) {
        await fs.mkdir(path.dirname(savePath), { recursive: true });
        await fs.writeFile(savePath, Buffer.from(base64, 'base64'));
      }

      return {
        content: [
          {
            type: 'image',
            data: base64,
            mimeType: format === 'jpeg' ? 'image/jpeg' : 'image/png',
          },
          {
            type: 'text',
            text: JSON.stringify({
              tabId: res.tabId,
              url: res.url,
              format,
              savedTo: savePath || null,
            }),
          },
        ],
      };
    } catch (err) {
      return asErrorText(err);
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
process.stderr.write(`[agy-chrome-bridge] MCP server ready (bridge ws://${HOST}:${PORT})\n`);
