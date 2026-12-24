const api = globalThis.browser ?? globalThis.chrome;
import { normalizePopupHostname } from '../protection/popup-policy.js';
const byId = (id) => document.getElementById(id);
let state = { globalEnabled: true, adsEnabled: true, minersEnabled: true, popupProtectionMode: 'enforce', popupBlockedDomains: [], popupAllowedDomains: [] };

function requestPermissions(request) {
  return new Promise((resolve) => api.permissions.request(request, resolve));
}
function send(message) {
  return new Promise((resolve, reject) => api.runtime.sendMessage(message, (result) => {
    const error = api.runtime.lastError;
    if (error) reject(new Error(error.message)); else resolve(result);
  }));
}
async function render() {
  const result = await send({ type: 'LOCALCACHE_OPERA_GET_STATE' });
  if (!result?.ok) throw new Error(result?.error ?? 'Could not read LocalCache state.');
  state = result.state;
  byId('global').checked = state.globalEnabled;
  byId('popup-mode').value = state.popupProtectionMode;
  byId('popup-mode').disabled = result.protection.popupProtection?.supported === false;
  renderDomainList('popup-block-list', state.popupBlockedDomains, 'popupBlockedDomains');
  renderDomainList('popup-allow-list', state.popupAllowedDomains, 'popupAllowedDomains');
  const p = result.protection;
  state.popupNavigationAccess = p.popupProtection?.hasNavigationAccess === true;
  const setupComplete = p.permissionsGranted && p.popupProtection?.hasNavigationAccess === true
    && p.downloadPermissionsGranted === true;
  byId('grant').disabled = setupComplete;
  byId('grant').textContent = setupComplete ? 'All supported permissions granted' : 'Grant all supported permissions';
  byId('status').textContent = `${p.permissionsGranted
    ? `${p.activeRuleCount} active bundled rules · Ads & trackers on · Cryptominers on. Third-party-only rules are conservatively skipped in this first adapter.`
    : 'Network access has not been granted. Protection rules are inactive.'} ${result.protection.popupProtection?.globalEnabled === false && state.popupProtectionMode !== 'off' ? 'Popup protection is paused by the master switch. ' : ''}${state.popupProtectionMode !== 'off' && result.protection.popupProtection?.finalCommitRecheck === false ? 'This Opera build cannot recheck a final URL after an about:blank popup. ' : ''}`;
}
function renderDomainList(containerId, domains, stateKey) {
  const container = byId(containerId);
  container.replaceChildren();
  for (const hostname of domains ?? []) {
    const row = document.createElement('div');
    row.className = 'domain-row';
    const label = document.createElement('span');
    label.textContent = hostname;
    const remove = document.createElement('button');
    remove.className = 'btn secondary';
    remove.style.width = 'auto';
    remove.style.margin = '0';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      await update(stateKey, state[stateKey].filter((item) => item !== hostname));
    });
    row.append(label, remove);
    container.append(row);
  }
}

async function addPopupDomain(inputId, stateKey) {
  const hostname = normalizePopupHostname(byId(inputId).value);
  if (!hostname) throw new Error('Enter a valid domain or HTTP/HTTPS origin without a path.');
  await update(stateKey, [...new Set([...(state[stateKey] ?? []), hostname])].slice(0, 50));
  byId(inputId).value = '';
}

async function update(key, value) {
  state = { ...state, [key]: value };
  const result = await send({ type: 'LOCALCACHE_OPERA_SET_STATE', state });
  if (!result?.ok) throw new Error(result?.error ?? 'Could not update protection.');
  await render();
}
byId('grant').addEventListener('click', async () => {
  byId('grant').disabled = true;
  try {
    const granted = await requestPermissions({
      permissions: ['webRequest', 'webRequestBlocking', 'webNavigation', 'downloads', 'alarms'],
      origins: ['http://*/*', 'https://*/*']
    });
    await render();
    if (!granted) byId('status').textContent += ' Partial permission grant: each supported service activates only when its complete permission and API requirements are met.';
  } catch (error) { byId('status').textContent = error.message; byId('grant').disabled = false; }
});
byId('global').addEventListener('change', (event) => update('globalEnabled', event.target.checked).catch((error) => { byId('status').textContent = error.message; }));
byId('dashboard').addEventListener('click', () => render().catch((error) => { byId('status').textContent = error.message; }));
byId('open-downloads').addEventListener('click', () => {
  try {
    api.tabs.create({ url: api.runtime.getURL('src/ui/downloads.html') }, () => {
      const error = api.runtime.lastError;
      if (error) byId('status').textContent = error.message;
      else window.close();
    });
  } catch (error) { byId('status').textContent = `Could not open the download manager: ${error.message}`; }
});
byId('popup-mode').addEventListener('change', async (event) => {
  try {
    if (event.target.value !== 'off' && !state.popupNavigationAccess) {
      throw new Error('Grant the consolidated supported permissions first.');
    }
    await update('popupProtectionMode', event.target.value);
  } catch (error) { byId('status').textContent = error.message; event.target.value = state.popupProtectionMode; }
});

byId('popup-block-add').addEventListener('click', () => addPopupDomain('popup-block-input', 'popupBlockedDomains').catch((error) => { byId('status').textContent = error.message; }));
byId('popup-allow-add').addEventListener('click', () => addPopupDomain('popup-allow-input', 'popupAllowedDomains').catch((error) => { byId('status').textContent = error.message; }));
render().catch((error) => { byId('status').textContent = error.message; });
