const dot = document.getElementById('dot');
const stateEl = document.getElementById('state');
const detailEl = document.getElementById('detail');
const serverUrlInput = document.getElementById('serverUrl');
const authTokenInput = document.getElementById('authToken');
const lockCheckbox = document.getElementById('lockControlledTabs');
const saveBtn = document.getElementById('saveBtn');
const reconnectBtn = document.getElementById('reconnectBtn');

async function refreshStatus() {
  const status = await chrome.runtime.sendMessage({ type: 'get_status' });
  const state = status?.connectionState || 'disconnected';
  dot.className = `dot ${state}`;
  stateEl.textContent =
    state === 'connected'
      ? 'Connected'
      : state === 'connecting'
        ? 'Connecting...'
        : 'Disconnected';
  detailEl.textContent = status?.connectionDetail || '';
  if (!serverUrlInput.value) {
    serverUrlInput.value = status?.serverUrl || 'ws://127.0.0.1:8829';
  }
  if (!authTokenInput.value && status?.authToken) {
    authTokenInput.value = status.authToken;
  }
  if (typeof status?.lockControlledTabs === 'boolean') {
    lockCheckbox.checked = status.lockControlledTabs;
  }
}

saveBtn.addEventListener('click', async () => {
  saveBtn.disabled = true;
  await chrome.runtime.sendMessage({
    type: 'save_config',
    serverUrl: serverUrlInput.value.trim() || 'ws://127.0.0.1:8829',
    authToken: authTokenInput.value.trim(),
    lockControlledTabs: lockCheckbox.checked,
  });
  setTimeout(async () => {
    await refreshStatus();
    saveBtn.disabled = false;
  }, 400);
});

reconnectBtn.addEventListener('click', async () => {
  reconnectBtn.disabled = true;
  await chrome.runtime.sendMessage({ type: 'reconnect' });
  setTimeout(async () => {
    await refreshStatus();
    reconnectBtn.disabled = false;
  }, 400);
});

void refreshStatus();
setInterval(() => void refreshStatus(), 1500);
