#!/usr/bin/env node
/**
 * cf-helper.mjs — Eval-free CurseForge browser helper built on the agy-chrome
 * primary/peer WebSocket broker (ws://127.0.0.1:8829/?role=client).
 *
 * Uses zero eval_js calls, opens protected background tabs (lock + group,
 * active: false), refuses raw HTML in Markdown descriptions (allows &nbsp;),
 * supports background verification screenshots, and cleans up tab groups.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WS_MODULE_PATH = path.resolve(__dirname, '..', 'server', 'node_modules', 'ws', 'index.js');

const wsMod = await import(pathToFileURL(WS_MODULE_PATH).href);
const WebSocket = wsMod.WebSocket || wsMod.default;

const HOST = '127.0.0.1';
const PORT = Number(process.env.AGY_CHROME_PORT || 8829);
const TOKEN = process.env.AGY_CHROME_TOKEN || '';
const DEFAULT_TIMEOUT_MS = Number(process.env.AGY_CHROME_TIMEOUT_MS || 25000);
const DEFAULT_GROUP = 'CF Helper';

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
};

const FORBIDDEN_HTML_TAGS = [
  'img', 'p', 'div', 'center', 'br', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'span', 'a', 'b', 'i', 'u', 'strong', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'hr', 'details', 'summary', 'iframe', 'script', 'style', 'font',
  'small', 'sub', 'sup', 'figure', 'figcaption', 'section', 'article',
];

const HTML_TAG_RE = new RegExp(`<\\/?\\s*(?:${FORBIDDEN_HTML_TAGS.join('|')})(?=[\\s/>])[^>]*>`, 'gi');
const HTML_ATTR_RE = /<[^>]*\b(?:width|height|style)\s*=\s*["']?[^"'>\s]+[^>]*>/gi;

function guessMimeType(filePath) {
  return MIME_MAP[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      if (flags[key] === undefined) {
        flags[key] = next;
      } else if (Array.isArray(flags[key])) {
        flags[key].push(next);
      } else {
        flags[key] = [flags[key], next];
      }
      i++;
    }
  }
  return { command: positionals[0] || 'help', positionals: positionals.slice(1), flags };
}

function asArray(val) {
  if (val === undefined || val === null || val === true) return [];
  return Array.isArray(val) ? val : [val];
}

function validateMarkdown(markdown) {
  const lines = markdown.split(/\r?\n/);
  const issues = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    // Strip inline code spans so mentions like `<img>` in prose are allowed
    const withoutCode = line.replace(/`[^`]*`/g, '');
    const lineNum = i + 1;

    HTML_TAG_RE.lastIndex = 0;
    let m;
    while ((m = HTML_TAG_RE.exec(withoutCode)) !== null) {
      issues.push({ line: lineNum, match: m[0], reason: 'Raw HTML tag is forbidden on CurseForge' });
    }

    HTML_ATTR_RE.lastIndex = 0;
    while ((m = HTML_ATTR_RE.exec(withoutCode)) !== null) {
      if (!issues.some((it) => it.line === lineNum && it.match === m[0])) {
        issues.push({ line: lineNum, match: m[0], reason: 'HTML sizing/style attribute is forbidden on CurseForge' });
      }
    }
  }

  return issues;
}

class BridgeClient {
  constructor() {
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    const url = new URL(`ws://${HOST}:${PORT}/`);
    url.searchParams.set('role', 'client');
    if (TOKEN) url.searchParams.set('token', TOKEN);

    await new Promise((resolve, reject) => {
      const ws = new WebSocket(url.toString());
      this.ws = ws;

      const onError = (err) => {
        ws.off('open', onOpen);
        reject(
          new Error(
            `Could not connect to agy-chrome bridge at ws://${HOST}:${PORT} (${err.message}). ` +
              `Make sure Antigravity or the agy-chrome MCP server is running.`
          )
        );
      };

      const onOpen = () => {
        ws.off('error', onError);
        resolve();
      };

      ws.once('open', onOpen);
      ws.once('error', onError);

      ws.on('message', (data) => {
        let msg;
        try {
          msg = JSON.parse(data.toString('utf8'));
        } catch {
          return;
        }
        if (typeof msg?.id === 'number' && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.ok) entry.resolve(msg.result);
          else entry.reject(new Error(msg.error || 'Bridge action failed'));
        }
      });

      ws.on('close', () => {
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error('Bridge connection closed'));
          this.pending.delete(id);
        }
      });
    });
  }

  send(action, params = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Bridge WebSocket is not open');
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for "${action}"`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, action, params, timeoutMs }), (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  close() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}

async function saveScreenshot(client, tabId, outPath) {
  const format = path.extname(outPath).toLowerCase() === '.jpg' || path.extname(outPath).toLowerCase() === '.jpeg'
    ? 'jpeg'
    : 'png';
  const res = await client.send('screenshot', { tabId, format, activate: false });
  const dataUrl = res.dataUrl || '';
  const prefix = `data:image/${format};base64,`;
  const base64 = dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : dataUrl;
  await fs.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  await fs.writeFile(outPath, Buffer.from(base64, 'base64'));
  return { tabId: res.tabId, url: res.url, format, savedTo: path.resolve(outPath) };
}

function getElements(snap) {
  if (!snap || typeof snap !== 'object') return [];
  if (Array.isArray(snap.elements)) return snap.elements;
  if (Array.isArray(snap.items)) return snap.items;
  return [];
}

function findFileInput(snap) {
  const els = getElements(snap);
  return (
    els.find((el) => {
      const tag = String(el.tag || el.tagName || '').toLowerCase();
      const type = String(el.type || '').toLowerCase();
      return tag === 'input' && type === 'file';
    }) || null
  );
}

function findDescriptionEditor(snap) {
  const els = getElements(snap);
  // Prefer textarea or contenteditable rich editors
  const byHint = els.find((el) => {
    const tag = String(el.tag || el.tagName || '').toLowerCase();
    const ce = el.contentEditable === true || String(el.contenteditable || el.contentEditable || '').toLowerCase() === 'true';
    const meta = [el.name, el.id, el.placeholder, el.label, el.ariaLabel, el.className, el.role]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return (tag === 'textarea' || ce || meta.includes('textbox') || meta.includes('prosemirror') || meta.includes('tiptap'))
      && /desc|markdown|editor|body|content/.test(meta);
  });
  if (byHint) return byHint;

  return (
    els.find((el) => String(el.tag || el.tagName || '').toLowerCase() === 'textarea') ||
    els.find((el) => el.contentEditable === true || String(el.role || '').toLowerCase() === 'textbox') ||
    null
  );
}

function findSaveButton(snap) {
  const els = getElements(snap);
  return (
    els.find((el) => {
      const tag = String(el.tag || el.tagName || '').toLowerCase();
      const role = String(el.role || '').toLowerCase();
      if (tag !== 'button' && tag !== 'input' && role !== 'button') return false;
      const text = [el.text, el.label, el.value, el.ariaLabel].filter(Boolean).join(' ').trim().toLowerCase();
      return text === 'save' || text === 'save changes' || text === 'update description';
    }) || null
  );
}

async function withTab(client, { url, groupTitle, keep }, fn) {
  const opened = await client.send('open_tab', {
    url,
    active: false,
    waitForLoad: true,
    group: true,
    groupTitle,
    lock: true,
  });
  const tabId = opened.tabId ?? opened.id;
  if (typeof tabId !== 'number') {
    throw new Error(`open_tab did not return a numeric tabId: ${JSON.stringify(opened)}`);
  }
  try {
    return await fn(tabId);
  } finally {
    if (!keep) {
      try {
        await client.send('close_group', { groupTitle });
      } catch (err) {
        console.error(`[cf-helper] warning: failed to close group "${groupTitle}": ${err.message}`);
      }
    }
  }
}

function printHelp() {
  console.log(`cf-helper.mjs — eval-free CurseForge helper via agy-chrome (ws://${HOST}:${PORT})

Usage:
  node scripts/cf-helper.mjs status
  node scripts/cf-helper.mjs check-md --file <DESCRIPTION.md>
  node scripts/cf-helper.mjs snapshot --url <url> [--group <title>] [--keep]
  node scripts/cf-helper.mjs desc --url <edit-url> --file <DESCRIPTION.md> [--ref <eN>] [--selector <css>] [--save] [--shot <out.png>] [--group <title>] [--keep]
  node scripts/cf-helper.mjs upload --url <legacy-upload-url> --file <img.png> [--file <img2.png> ...] [--ref <eN>] [--selector <css>] [--debugger] [--shot <out.png>] [--group <title>] [--keep]
  node scripts/cf-helper.mjs shot --url <url> --out <out.png> [--group <title>] [--keep]

Environment:
  AGY_CHROME_PORT        WebSocket port (default: 8829)
  AGY_CHROME_TOKEN       Optional auth token
  AGY_CHROME_TIMEOUT_MS  Per-command timeout in ms (default: 25000)

Notes:
  - Uses zero eval_js calls (Chrome Web Store MV3 safe).
  - Refuses raw HTML tags (<img>, width="...", <p>, <div>, <center>, <br>, <table>, style=) in descriptions.
  - Allows &nbsp; blank lines around section header banners and badges.
  - Opens protected background tabs (lock: true, group: true, active: false) and closes the group when done unless --keep is passed.
`);
}

async function main() {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2));
  const groupTitle = typeof flags.group === 'string' ? flags.group : DEFAULT_GROUP;
  const keep = Boolean(flags.keep);

  if (command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return;
  }

  if (command === 'check-md') {
    const filePath = typeof flags.file === 'string' ? flags.file : positionals[0];
    if (!filePath) throw new Error('check-md requires --file <DESCRIPTION.md>');
    const text = await fs.readFile(filePath, 'utf8');
    const issues = validateMarkdown(text);
    if (issues.length > 0) {
      console.error(`Markdown check FAILED for ${filePath} (${issues.length} issue(s)):`);
      for (const it of issues) {
        console.error(`  Line ${it.line}: ${it.match} — ${it.reason}`);
      }
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({ ok: true, file: path.resolve(filePath), bytes: Buffer.byteLength(text, 'utf8'), issues: [] }, null, 2));
    return;
  }

  const client = new BridgeClient();
  await client.connect();

  try {
    if (command === 'status') {
      const status = await client.send('chrome_status', {}, 5000);
      console.log(JSON.stringify(status, null, 2));
      return;
    }

    if (command === 'snapshot') {
      const url = flags.url || positionals[0];
      if (!url) throw new Error('snapshot requires --url <url>');
      const snap = await withTab(client, { url, groupTitle, keep }, async (tabId) => {
        const res = await client.send('snapshot', { tabId, maxElements: 200, maxTextChars: 4000 });
        return { tabId, ...res };
      });
      console.log(JSON.stringify(snap, null, 2));
      return;
    }

    if (command === 'shot') {
      const url = flags.url || positionals[0];
      const out = flags.out || flags.shot;
      if (!url || !out) throw new Error('shot requires --url <url> --out <path.png>');
      const res = await withTab(client, { url, groupTitle, keep }, async (tabId) => saveScreenshot(client, tabId, out));
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    if (command === 'desc') {
      const url = flags.url;
      const filePath = typeof flags.file === 'string' ? flags.file : undefined;
      if (!url || !filePath) throw new Error('desc requires --url <edit-url> --file <DESCRIPTION.md>');

      const text = await fs.readFile(filePath, 'utf8');
      const issues = validateMarkdown(text);
      if (issues.length > 0) {
        console.error(`Refusing to paste raw HTML into CurseForge (${issues.length} issue(s) in ${filePath}):`);
        for (const it of issues) {
          console.error(`  Line ${it.line}: ${it.match} — ${it.reason}`);
        }
        process.exitCode = 1;
        return;
      }

      const result = await withTab(client, { url, groupTitle, keep }, async (tabId) => {
        let ref = typeof flags.ref === 'string' ? flags.ref : undefined;
        const selector = typeof flags.selector === 'string' ? flags.selector : undefined;

        const snap = await client.send('snapshot', { tabId, maxElements: 200, maxTextChars: 3000 });
        if (!ref && !selector) {
          const editor = findDescriptionEditor(snap);
          if (!editor?.ref) {
            throw new Error(
              'Could not auto-detect description editor in snapshot. ' +
                'Pass --ref <eN> or --selector <css>, or inspect with: cf-helper.mjs snapshot --url <url>'
            );
          }
          ref = editor.ref;
        }

        const pasteRes = await client.send('paste', { tabId, ref, selector, value: text, replace: true });
        let saved = false;
        let saveButton = null;

        if (flags.save) {
          const postSnap = await client.send('snapshot', { tabId, maxElements: 200, maxTextChars: 2000 });
          saveButton = findSaveButton(postSnap);
          if (saveButton?.ref) {
            await client.send('click', { tabId, ref: saveButton.ref });
            saved = true;
          } else {
            throw new Error('Pasted description, but could not auto-detect Save button. Re-run with --keep to inspect.');
          }
        }

        const shot = typeof flags.shot === 'string' ? await saveScreenshot(client, tabId, flags.shot) : null;
        return {
          ok: true,
          tabId,
          editorRef: ref || null,
          editorSelector: selector || null,
          bytes: Buffer.byteLength(text, 'utf8'),
          pasteResult: pasteRes,
          saved,
          saveButton: saveButton ? { ref: saveButton.ref, text: saveButton.text || saveButton.label || saveButton.value } : null,
          shot,
          keptOpen: keep,
        };
      });

      console.log(JSON.stringify(result, null, 2));
      return;
    }

    if (command === 'upload') {
      const url = flags.url;
      const filePaths = asArray(flags.file);
      if (!url || filePaths.length === 0) {
        throw new Error('upload requires --url <legacy-upload-url> --file <path> [--file <path2> ...]');
      }

      const resolved = [];
      for (const fp of filePaths) {
        const abs = path.resolve(fp);
        const stat = await fs.stat(abs);
        if (!stat.isFile()) throw new Error(`Not a file: ${abs}`);
        resolved.push({ abs, stat });
      }

      const useDebugger = Boolean(flags.debugger);
      const result = await withTab(client, { url, groupTitle, keep }, async (tabId) => {
        let ref = typeof flags.ref === 'string' ? flags.ref : undefined;
        const selector = typeof flags.selector === 'string' ? flags.selector : undefined;

        if (!ref && !selector) {
          const snap = await client.send('snapshot', { tabId, maxElements: 200, maxTextChars: 2000 });
          const input = findFileInput(snap);
          if (!input?.ref) {
            throw new Error(
              'No <input type="file"> found in DOM. The new authors.curseforge.com UI creates detached file inputs on click — ' +
                'use the legacy CurseForge image/logo upload page where <input type="file"> is mounted in the DOM.'
            );
          }
          ref = input.ref;
        }

        let uploadRes;
        if (useDebugger) {
          uploadRes = await client.send(
            'upload_file',
            { tabId, ref, selector, filePaths: resolved.map((f) => f.abs), useDebugger: true },
            60000
          );
        } else {
          const files = [];
          for (const { abs, stat } of resolved) {
            const buf = await fs.readFile(abs);
            files.push({
              name: path.basename(abs),
              mimeType: guessMimeType(abs),
              lastModified: Math.floor(stat.mtimeMs),
              base64: buf.toString('base64'),
            });
          }
          uploadRes = await client.send('upload_file', { tabId, ref, selector, files, useDebugger: false }, 60000);
        }

        const shot = typeof flags.shot === 'string' ? await saveScreenshot(client, tabId, flags.shot) : null;
        return {
          ok: true,
          tabId,
          fileInputRef: ref || null,
          fileInputSelector: selector || null,
          mode: useDebugger ? 'debugger' : 'dataTransfer',
          files: resolved.map((f) => f.abs),
          uploadResult: uploadRes,
          shot,
          reminder: 'For project logos/icons, stretch the crop selector edge-to-edge before saving!',
          keptOpen: keep,
        };
      });

      console.log(JSON.stringify(result, null, 2));
      return;
    }

    throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  } finally {
    client.close();
  }
}

main().catch((err) => {
  console.error(`[cf-helper] ${err.message}`);
  process.exit(1);
});
