import { browserApi, sendMessage } from '../platform/browser-api.js';
import { COMMANDS } from '../shared/constants.js';
import { callWebExtensionMethod, getDownloadApiCapabilities, summarizeDownloadItem } from '../protection/download-manager.js';

const byId = (id) => document.getElementById(id);
const feedback = byId('feedback');
let currentState = null;
const downloadCapabilities = getDownloadApiCapabilities(browserApi);

function setFeedback(message) {
  feedback.textContent = message;
}

async function refreshActiveDownloads() {
  const label = byId('quick-downloads-state');
  const list = byId('quick-downloads-list');
  list.replaceChildren();
  if (!downloadCapabilities.supported) {
    label.textContent = 'Unavailable';
    const copy = document.createElement('p');
    copy.className = 'muted small';
    copy.textContent = 'This browser does not expose native download methods to the extension. Use the browser’s own download controls.';
    list.append(copy);
    return;
  }
  try {
    const granted = await callWebExtensionMethod(browserApi.permissions, 'contains', [{ permissions: ['downloads'] }], browserApi.runtime);
    if (granted !== true) {
      label.textContent = 'Not enabled';
      const copy = document.createElement('p');
      copy.className = 'muted small';
      copy.textContent = 'Enable the optional Downloads permission in the manager to show active transfers here.';
      list.append(copy);
      return;
    }
    const raw = await callWebExtensionMethod(browserApi.downloads, 'search', [{ state: 'in_progress', limit: 10 }], browserApi.runtime);
    const active = (Array.isArray(raw) ? raw : []).map(summarizeDownloadItem).filter(Boolean).slice(0, 3);
    label.textContent = `${active.length} shown`;
    if (!active.length) {
      const copy = document.createElement('p');
      copy.className = 'muted small';
      copy.textContent = 'No active downloads right now.';
      list.append(copy);
      return;
    }
    for (const item of active) {
      const row = document.createElement('div');
      row.className = 'quick-download-item';
      const top = document.createElement('div');
      top.className = 'quick-download-top';
      const name = document.createElement('strong');
      name.textContent = item.filename;
      const progress = document.createElement('span');
      progress.textContent = item.paused ? 'Paused' : item.progress === null ? 'Downloading' : `${Math.round(item.progress)}%`;
      top.append(name, progress);
      row.append(top);
      if (item.progress !== null) {
        const track = document.createElement('div');
        track.className = 'download-progress';
        const bar = document.createElement('span');
        bar.style.width = `${item.progress.toFixed(1)}%`;
        track.append(bar);
        row.append(track);
      }
      list.append(row);
    }
  } catch (error) {
    label.textContent = 'Unavailable';
    const copy = document.createElement('p');
    copy.className = 'muted small';
    copy.textContent = `Could not read active downloads: ${error.message}`;
    list.append(copy);
  }
}

async function refresh() {
  try {
    const response = await sendMessage({ type: COMMANDS.GET_STATE });
    if (!response?.ok) throw new Error(response?.error ?? 'Could not read LocalCache state.');
    currentState = response.state;
    const hostname = currentState.currentSite;
    byId('permission-card').hidden = currentState.clickObservationEnabled;
    byId('site-host').textContent = hostname ?? 'No website detected';
    const protectionActive = Object.values(currentState.protection?.activeCategories ?? {}).some(Boolean);
    byId('site-status').textContent = !hostname ? 'Unavailable' : currentState.currentSitePaused ? 'Paused' : !currentState.globalEnabled ? 'Global off' : protectionActive ? 'Protected' : 'Protection off';
    byId('site-copy').textContent = hostname
      ? currentState.currentSitePaused ? 'Network protection is bypassed for this website.' : protectionActive ? 'Selected LocalCache network rules are active.' : 'Per-site preferences are available; no network category is active.'
      : 'Open a regular HTTP or HTTPS website to view site preferences.';
    byId('global-toggle').checked = currentState.globalEnabled;
    byId('site-toggle').disabled = !hostname;
    byId('site-toggle').textContent = currentState.currentSitePaused ? 'Resume on this website' : 'Pause on this website';
  } catch (error) {
    setFeedback(error.message);
  }
  await refreshActiveDownloads();
}

byId('global-toggle').addEventListener('change', async (event) => {
  const enabled = event.currentTarget.checked;
  const hasConfiguredProtection = currentState?.preferences?.adAndTrackerProtection || currentState?.preferences?.cryptominerProtection;
  if (enabled && hasConfiguredProtection && !currentState?.protection?.hasHostAccess) {
    const granted = await browserApi.permissions.request({ origins: ['http://*/*', 'https://*/*'] });
    if (!granted) {
      event.currentTarget.checked = false;
      setFeedback('Website access was not granted. Protection remains inactive.');
      return;
    }
  }
  const result = await sendMessage({ type: COMMANDS.SET_GLOBAL_ENABLED, enabled });
  if (!result?.ok) {
    event.currentTarget.checked = !enabled;
    setFeedback(result?.error ?? 'Could not update preference.');
    return;
  }
  setFeedback('Master preference saved. Active protection rule sets have been updated.');
  await refresh();
});

byId('site-toggle').addEventListener('click', async () => {
  if (!currentState?.currentSite) return;
  const enabled = currentState.currentSitePaused;
  const result = await sendMessage({
    type: COMMANDS.SET_SITE_ENABLED,
    hostname: currentState.currentSite,
    enabled
  });
  if (!result?.ok) {
    setFeedback(result?.error ?? 'Could not update site preference.');
    return;
  }
  setFeedback('Website preference saved.');
  await refresh();
});

byId('grant-site-access').addEventListener('click', async () => {
  try {
    const granted = await browserApi.permissions.request({
      permissions: ['webNavigation'],
      origins: ['http://*/*', 'https://*/*']
    });
    if (granted) {
      const sync = await sendMessage({ type: COMMANDS.SYNC_SITE_ACCESS });
      if (!sync?.ok || !sync.registered) throw new Error(sync?.error ?? 'Website access was granted, but the observer could not be registered.');
      setFeedback('Website and navigation access granted. Reload this page to start click observation.');
    } else {
      setFeedback('Required access was not granted.');
    }
    await refresh();
  } catch (error) {
    setFeedback(error.message);
  }
});

async function openDownloadsPage() {
  try {
    await browserApi.tabs.create({ url: browserApi.runtime.getURL('src/ui/downloads.html') });
    window.close();
  } catch (error) { setFeedback(`Could not open the download manager: ${error.message}`); }
}
byId('open-downloads-inline').addEventListener('click', openDownloadsPage);

byId('open-dashboard').addEventListener('click', async () => {
  try {
    const result = await sendMessage({ type: COMMANDS.OPEN_DASHBOARD });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not open the dashboard.');
    window.close();
  } catch (error) {
    setFeedback(error.message);
  }
});

refresh();
