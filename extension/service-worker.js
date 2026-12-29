const DEFAULT_URL = 'ws://127.0.0.1:8829';
const ALARM_NAME = 'agy-chrome-keepalive';
const GROUP_TITLE = 'Antigravity';
const GROUP_COLOR = 'purple';
const VALID_GROUP_COLORS = new Set([
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
]);

let ws = null;
let reconnectTimer = null;
let reconnectDelayMs = 1000;
let isConnecting = false;

async function getConfig() {
  const { serverUrl = DEFAULT_URL, authToken = '' } = await chrome.storage.local.get([
    'serverUrl',
    'authToken',
  ]);
  return { serverUrl, authToken };
}

async function setStatus(state, detail = '') {
  await chrome.storage.local.set({
    connectionState: state,
    connectionDetail: detail,
    lastStatusAt: Date.now(),
  });
  const badge =
    state === 'connected' ? 'ON' : state === 'connecting' ? '...' : 'OFF';
  const color =
    state === 'connected'
      ? '#16a34a'
      : state === 'connecting'
        ? '#d97706'
        : '#6b7280';
  await chrome.action.setBadgeText({ text: badge });
  await chrome.action.setBadgeBackgroundColor({ color });
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, 10000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, delay);
}

async function connect(force = false) {
  if (isConnecting) return;
  if (ws && ws.readyState === WebSocket.OPEN && !force) return;
  if (ws && (ws.readyState === WebSocket.CONNECTING || force)) {
    try {
      ws.close();
    } catch {
      // ignore
    }
    ws = null;
  }

  isConnecting = true;
  await setStatus('connecting', 'Connecting to local bridge...');

  try {
    const { serverUrl, authToken } = await getConfig();
    const url = new URL(serverUrl);
    if (authToken) {
      url.searchParams.set('token', authToken);
    }

    const socket = new WebSocket(url.toString());
    ws = socket;

    socket.addEventListener('open', async () => {
      isConnecting = false;
      reconnectDelayMs = 1000;
      await setStatus('connected', serverUrl);
      socket.send(
        JSON.stringify({
          type: 'hello',
          extensionVersion: chrome.runtime.getManifest().version,
          userAgent: navigator.userAgent,
        })
      );
    });

    socket.addEventListener('message', (event) => {
      void handleServerMessage(socket, event.data);
    });

    socket.addEventListener('close', async (event) => {
      if (ws === socket) ws = null;
      isConnecting = false;
      await setStatus(
        'disconnected',
        event.reason || `Closed (${event.code})`
      );
      scheduleReconnect();
    });

    socket.addEventListener('error', async () => {
      isConnecting = false;
      await setStatus('disconnected', 'Bridge not reachable');
    });
  } catch (err) {
    isConnecting = false;
    await setStatus('disconnected', String(err?.message || err));
    scheduleReconnect();
  }
}

async function ensureAntigravityGroup(tabId, windowId, title = GROUP_TITLE, color = GROUP_COLOR) {
  if (!chrome.tabGroups || !chrome.tabs.group) return null;
  const groupTitle = (title || GROUP_TITLE).trim() || GROUP_TITLE;
  const groupColor = VALID_GROUP_COLORS.has(color) ? color : GROUP_COLOR;
  try {
    const existing = await chrome.tabGroups.query({
      windowId,
      title: groupTitle,
    });
    if (existing.length > 0) {
      const groupId = existing[0].id;
      await chrome.tabs.group({ groupId, tabIds: [tabId] });
      return groupId;
    }
    const groupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(groupId, {
      title: groupTitle,
      color: groupColor,
      collapsed: false,
    });
    return groupId;
  } catch {
    return null;
  }
}

async function screenshotViaDebugger(tabId, format = 'png') {
  if (!chrome.debugger) {
    throw new Error(
      'Background-tab screenshot requires chrome.debugger (not available in Firefox). Pass activate: true to capture the active tab.'
    );
  }
  const target = { tabId };
  let attached = false;
  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    const { data } = await chrome.debugger.sendCommand(
      target,
      'Page.captureScreenshot',
      { format }
    );
    return `data:image/${format};base64,${data}`;
  } finally {
    if (attached) {
      try {
        await chrome.debugger.detach(target);
      } catch {
        // ignore
      }
    }
  }
}

async function resolveTab(tabId) {
  if (typeof tabId === 'number') {
    return await chrome.tabs.get(tabId);
  }
  const [activeTab] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
  });
  if (activeTab) return activeTab;
  const [anyTab] = await chrome.tabs.query({});
  if (!anyTab) throw new Error('No open Chrome tabs found');
  return anyTab;
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.status === 'complete') return tab;
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error(`Timed out waiting for tab ${tabId} to finish loading`));
    }, timeoutMs);

    const listener = (updatedId, changeInfo, updatedTab) => {
      if (updatedId === tabId && changeInfo.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(updatedTab);
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function installPageTelemetry(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => {
      if (window.__agyTelemetryInstalled) return;
      window.__agyTelemetryInstalled = true;
      const MAX = 200;
      const consoleLogs = (window.__agyConsoleLogs = []);
      const networkErrors = (window.__agyNetworkErrors = []);
      const push = (arr, item) => {
        arr.push(item);
        if (arr.length > MAX) arr.shift();
      };
      const fmt = (args) =>
        Array.from(args)
          .map((a) => {
            if (typeof a === 'string') return a;
            if (a instanceof Error) return a.stack || a.message;
            try {
              return JSON.stringify(a);
            } catch {
              return String(a);
            }
          })
          .join(' ')
          .slice(0, 1000);

      for (const level of ['error', 'warn', 'info', 'log']) {
        const orig = console[level];
        if (typeof orig !== 'function') continue;
        console[level] = function (...args) {
          push(consoleLogs, { level, text: fmt(args), ts: Date.now() });
          return orig.apply(this, args);
        };
      }

      window.addEventListener('error', (e) => {
        push(consoleLogs, {
          level: 'error',
          text:
            (e.message || 'Uncaught error') +
            (e.filename ? ` @ ${e.filename}:${e.lineno}` : ''),
          ts: Date.now(),
        });
      });

      window.addEventListener('unhandledrejection', (e) => {
        const r = e.reason;
        push(consoleLogs, {
          level: 'error',
          text: `UnhandledPromiseRejection: ${r?.stack || r?.message || String(r)}`,
          ts: Date.now(),
        });
      });

      const origFetch = window.fetch;
      if (typeof origFetch === 'function') {
        window.fetch = async function (input, init) {
          const url = typeof input === 'string' ? input : input?.url || '';
          const method = (init?.method || input?.method || 'GET').toUpperCase();
          try {
            const res = await origFetch.apply(this, arguments);
            if (!res.ok) {
              push(networkErrors, {
                kind: 'fetch',
                method,
                url,
                status: res.status,
                statusText: res.statusText || '',
                ts: Date.now(),
              });
            }
            return res;
          } catch (err) {
            push(networkErrors, {
              kind: 'fetch',
              method,
              url,
              status: 0,
              error: String(err?.message || err),
              ts: Date.now(),
            });
            throw err;
          }
        };
      }

      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (method, url) {
        this.__agyMethod = String(method || 'GET').toUpperCase();
        this.__agyUrl = String(url || '');
        return origOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function () {
        this.addEventListener('loadend', () => {
          if (this.status === 0 || this.status >= 400) {
            push(networkErrors, {
              kind: 'xhr',
              method: this.__agyMethod || 'GET',
              url: this.__agyUrl || '',
              status: this.status,
              statusText: this.statusText || '',
              ts: Date.now(),
            });
          }
        });
        return origSend.apply(this, arguments);
      };
    },
  });
}

async function ensureContentScript(tabId) {
  await installPageTelemetry(tabId);
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content.js'],
  });
}

async function sendToContent(tabId, payload) {
  await ensureContentScript(tabId);
  return await chrome.tabs.sendMessage(tabId, payload);
}

async function uploadViaDebugger(tabId, selector, filePaths) {
  if (!chrome.debugger) {
    throw new Error(
      'chrome.debugger is not available in this browser (Firefox). Omit useDebugger to use DataTransfer upload instead.'
    );
  }
  const target = { tabId };
  let attached = false;
  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    const { root } = await chrome.debugger.sendCommand(target, 'DOM.getDocument', {
      depth: 1,
    });
    const { nodeId } = await chrome.debugger.sendCommand(
      target,
      'DOM.querySelector',
      {
        nodeId: root.nodeId,
        selector,
      }
    );
    if (!nodeId) {
      throw new Error(`No element matched selector: ${selector}`);
    }
    await chrome.debugger.sendCommand(target, 'DOM.setFileInputFiles', {
      nodeId,
      files: filePaths,
    });
    return {
      ok: true,
      method: 'debugger',
      selector,
      files: filePaths,
    };
  } finally {
    if (attached) {
      try {
        await chrome.debugger.detach(target);
      } catch {
        // ignore
      }
    }
  }
}

async function dispatchAction(action, params = {}) {
  switch (action) {
    case 'ping': {
      return { ok: true, ts: Date.now() };
    }

    case 'list_tabs': {
      const tabs = await chrome.tabs.query({});
      return tabs.map((t) => ({
        id: t.id,
        windowId: t.windowId,
        index: t.index,
        active: t.active,
        pinned: t.pinned,
        status: t.status,
        title: t.title || '',
        url: t.url || '',
      }));
    }

    case 'open_tab': {
      const tab = await chrome.tabs.create({
        url: params.url || 'about:blank',
        active: Boolean(params.active),
      });
      if (params.group !== false) {
        await ensureAntigravityGroup(
          tab.id,
          tab.windowId,
          params.groupTitle,
          params.groupColor
        );
      }
      if (params.url && params.waitForLoad !== false) {
        await waitForTabComplete(tab.id, params.timeoutMs || 15000);
      }
      const { lockControlledTabs = true } = await chrome.storage.local.get([
        'lockControlledTabs',
      ]);
      if (params.lock !== false && lockControlledTabs && params.url && /^https?:\/\//i.test(params.url)) {
        try {
          await sendToContent(tab.id, { type: 'set_lock', locked: true });
        } catch {
          // ignore pages that disallow script injection
        }
      }
      const fresh = await chrome.tabs.get(tab.id);
      return {
        id: fresh.id,
        windowId: fresh.windowId,
        groupId: fresh.groupId,
        active: fresh.active,
        locked: Boolean(params.lock !== false && lockControlledTabs && params.url && /^https?:\/\//i.test(params.url)),
        title: fresh.title || '',
        url: fresh.url || '',
      };
    }

    case 'close_tab': {
      const tab = await resolveTab(params.tabId);
      await chrome.tabs.remove(tab.id);
      return { ok: true, closedTabId: tab.id };
    }

    case 'close_group': {
      const title = (params.groupTitle || GROUP_TITLE).trim();
      const groups = await chrome.tabGroups.query({ title });
      const closedTabIds = [];
      for (const g of groups) {
        const tabs = await chrome.tabs.query({ groupId: g.id });
        const ids = tabs.map((t) => t.id).filter((id) => typeof id === 'number');
        if (ids.length) {
          await chrome.tabs.remove(ids);
          closedTabIds.push(...ids);
        }
      }
      return {
        ok: true,
        groupTitle: title,
        groupsMatched: groups.length,
        closedCount: closedTabIds.length,
        closedTabIds,
      };
    }

    case 'list_downloads': {
      if (!chrome.downloads) {
        throw new Error('downloads permission not active — reload extension in chrome://extensions');
      }
      const query = {
        limit: params.limit || 20,
        orderBy: ['-startTime'],
      };
      if (params.state) query.state = params.state;
      if (params.filenameRegex) query.filenameRegex = params.filenameRegex;
      const items = await chrome.downloads.search(query);
      return items.map((d) => ({
        id: d.id,
        filename: d.filename || '',
        url: d.finalUrl || d.url || '',
        mime: d.mime || '',
        state: d.state,
        danger: d.danger,
        bytesReceived: d.bytesReceived,
        totalBytes: d.totalBytes,
        startTime: d.startTime,
        endTime: d.endTime || null,
        error: d.error || null,
      }));
    }

    case 'wait_for_download': {
      if (!chrome.downloads) {
        throw new Error('downloads permission not active — reload extension in chrome://extensions');
      }
      const timeoutMs = params.timeoutMs || 30000;
      const deadline = Date.now() + timeoutMs;
      const minStartMs = params.startedAfterMs || Date.now() - 5000;
      while (Date.now() < deadline) {
        const query = { limit: 15, orderBy: ['-startTime'] };
        if (params.filenameRegex) query.filenameRegex = params.filenameRegex;
        const items = await chrome.downloads.search(query);
        const match = items.find((d) => {
          const started = d.startTime ? Date.parse(d.startTime) : 0;
          return started >= minStartMs && (d.state === 'complete' || d.state === 'interrupted');
        });
        if (match) {
          return {
            ok: match.state === 'complete',
            id: match.id,
            filename: match.filename || '',
            url: match.finalUrl || match.url || '',
            state: match.state,
            totalBytes: match.totalBytes,
            error: match.error || null,
          };
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      throw new Error(`Timed out after ${timeoutMs}ms waiting for download`);
    }

    case 'navigate': {
      const tab = await resolveTab(params.tabId);
      if (params.activate) {
        await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
      }
      await chrome.tabs.update(tab.id, { url: params.url });
      if (params.waitForLoad !== false) {
        await waitForTabComplete(tab.id, params.timeoutMs || 15000);
      }
      const fresh = await chrome.tabs.get(tab.id);
      return {
        id: fresh.id,
        title: fresh.title || '',
        url: fresh.url || '',
        status: fresh.status,
      };
    }

    case 'snapshot': {
      const tab = await resolveTab(params.tabId);
      const data = await sendToContent(tab.id, {
        type: 'snapshot',
        maxElements: params.maxElements || 150,
        maxTextChars: params.maxTextChars || 4000,
      });
      return { tabId: tab.id, title: tab.title || '', url: tab.url || '', ...data };
    }

    case 'click': {
      const tab = await resolveTab(params.tabId);
      return await sendToContent(tab.id, {
        type: 'click',
        ref: params.ref,
        selector: params.selector,
      });
    }

    case 'hover': {
      const tab = await resolveTab(params.tabId);
      return await sendToContent(tab.id, {
        type: 'hover',
        ref: params.ref,
        selector: params.selector,
      });
    }

    case 'press_key': {
      const tab = await resolveTab(params.tabId);
      return await sendToContent(tab.id, {
        type: 'press_key',
        key: params.key,
        code: params.code,
        ctrlKey: params.ctrlKey,
        shiftKey: params.shiftKey,
        altKey: params.altKey,
        metaKey: params.metaKey,
        ref: params.ref,
        selector: params.selector,
      });
    }

    case 'select_option': {
      const tab = await resolveTab(params.tabId);
      return await sendToContent(tab.id, {
        type: 'select_option',
        ref: params.ref,
        selector: params.selector,
        value: params.value,
        label: params.label,
        index: params.index,
      });
    }

    case 'set_tab_lock': {
      const tab = await resolveTab(params.tabId);
      return await sendToContent(tab.id, {
        type: 'set_lock',
        locked: Boolean(params.locked),
      });
    }

    case 'wait_for': {
      const tab = await resolveTab(params.tabId);
      return await sendToContent(tab.id, {
        type: 'wait_for',
        selector: params.selector,
        text: params.text,
        urlIncludes: params.urlIncludes,
        timeoutMs: params.timeoutMs || 10000,
      });
    }

    case 'get_console_logs': {
      const tab = await resolveTab(params.tabId);
      await ensureContentScript(tab.id);
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'MAIN',
        func: (level, clear) => {
          const logs = Array.isArray(window.__agyConsoleLogs) ? window.__agyConsoleLogs : [];
          const filtered = level ? logs.filter((l) => l.level === level) : logs.slice();
          if (clear && Array.isArray(window.__agyConsoleLogs)) {
            window.__agyConsoleLogs.length = 0;
          }
          return { count: filtered.length, logs: filtered };
        },
        args: [params.level || null, Boolean(params.clear)],
      });
      return res?.result ?? { count: 0, logs: [] };
    }

    case 'get_network_errors': {
      const tab = await resolveTab(params.tabId);
      await ensureContentScript(tab.id);
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'MAIN',
        func: (clear) => {
          const errs = Array.isArray(window.__agyNetworkErrors) ? window.__agyNetworkErrors : [];
          const copy = errs.slice();
          if (clear && Array.isArray(window.__agyNetworkErrors)) {
            window.__agyNetworkErrors.length = 0;
          }
          return { count: copy.length, errors: copy };
        },
        args: [Boolean(params.clear)],
      });
      return res?.result ?? { count: 0, errors: [] };
    }

    case 'fill': {
      const tab = await resolveTab(params.tabId);
      return await sendToContent(tab.id, {
        type: 'fill',
        ref: params.ref,
        selector: params.selector,
        value: params.value,
        submit: Boolean(params.submit),
      });
    }

    case 'scroll': {
      const tab = await resolveTab(params.tabId);
      return await sendToContent(tab.id, {
        type: 'scroll',
        deltaX: params.deltaX || 0,
        deltaY: params.deltaY ?? 600,
        position: params.position,
        ref: params.ref,
        selector: params.selector,
      });
    }

    case 'upload_file': {
      const tab = await resolveTab(params.tabId);
      if (params.useDebugger) {
        if (!chrome.debugger) {
          throw new Error(
            'useDebugger is not supported in Firefox. Omit useDebugger to use DataTransfer upload instead.'
          );
        }
        let selector = params.selector;
        if (!selector && params.ref) {
          const resolved = await sendToContent(tab.id, {
            type: 'get_selector',
            ref: params.ref,
          });
          selector = resolved.selector;
        }
        if (!selector) {
          throw new Error('upload_file with useDebugger requires a selector or valid ref');
        }
        return await uploadViaDebugger(tab.id, selector, params.filePaths || []);
      }

      const result = await sendToContent(tab.id, {
        type: 'upload_file',
        ref: params.ref,
        selector: params.selector,
        files: params.files || [],
      });
      return result;
    }

    case 'screenshot': {
      const tab = await resolveTab(params.tabId);
      const format = params.format || 'png';
      let dataUrl;
      if (tab.active) {
        dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format });
      } else if (params.activate === true) {
        await chrome.tabs.update(tab.id, { active: true });
        dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format });
      } else {
        dataUrl = await screenshotViaDebugger(tab.id, format);
      }
      return {
        tabId: tab.id,
        url: tab.url || '',
        format,
        dataUrl,
      };
    }

    case 'eval_js': {
      const tab = await resolveTab(params.tabId);
      const world = params.world === 'ISOLATED' ? 'ISOLATED' : 'MAIN';
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world,
        func: (code) => {
          try {
            // eslint-disable-next-line no-new-func
            const fn = new Function(`return (${code});`);
            return { ok: true, value: fn() };
          } catch {
            try {
              // eslint-disable-next-line no-new-func
              const fn = new Function(code);
              return { ok: true, value: fn() };
            } catch (err) {
              return { ok: false, error: String(err?.message || err) };
            }
          }
        },
        args: [params.code],
      });
      return result?.result ?? { ok: false, error: 'No result returned' };
    }

    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

async function handleServerMessage(socket, raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (!msg || typeof msg.id === 'undefined' || !msg.action) return;

  try {
    const result = await dispatchAction(msg.action, msg.params || {});
    socket.send(JSON.stringify({ id: msg.id, ok: true, result }));
  } catch (err) {
    socket.send(
      JSON.stringify({
        id: msg.id,
        ok: false,
        error: String(err?.message || err),
      })
    );
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  void connect();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  void connect();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    void connect();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message?.type === 'reconnect') {
      await connect(true);
      sendResponse({ ok: true });
      return;
    }
    if (message?.type === 'get_status') {
      const data = await chrome.storage.local.get([
        'serverUrl',
        'authToken',
        'lockControlledTabs',
        'connectionState',
        'connectionDetail',
        'lastStatusAt',
      ]);
      sendResponse({
        serverUrl: data.serverUrl || DEFAULT_URL,
        authToken: data.authToken || '',
        lockControlledTabs: data.lockControlledTabs !== false,
        connectionState: data.connectionState || 'disconnected',
        connectionDetail: data.connectionDetail || '',
        lastStatusAt: data.lastStatusAt || 0,
      });
      return;
    }
    if (message?.type === 'save_config') {
      const updates = {
        serverUrl: message.serverUrl || DEFAULT_URL,
        authToken: message.authToken || '',
      };
      if (typeof message.lockControlledTabs === 'boolean') {
        updates.lockControlledTabs = message.lockControlledTabs;
      }
      await chrome.storage.local.set(updates);
      await connect(true);
      sendResponse({ ok: true });
      return;
    }
    sendResponse({ ok: false, error: 'Unknown message type' });
  })();
  return true;
});

// Attempt connection whenever the service worker spins up.
chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
void connect();
