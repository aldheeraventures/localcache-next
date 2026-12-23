import { initializeDownloadQueueView } from './download-queue-view.js';
import {
  DOWNLOAD_HISTORY_LIMIT,
  callWebExtensionMethod,
  getAvailableDownloadActions,
  getDownloadApiCapabilities,
  summarizeDownloadItem,
  validateDownloadUrl
} from '../protection/download-manager.js';

const POLL_INTERVAL_MS = 1_500;

export function initializeDownloadManager(root, api) {
  if (!root) throw new Error('The downloads manager root element is missing.');
  const capabilities = getDownloadApiCapabilities(api);
  const state = { items: [], filter: 'all', hasPermission: false, loading: false, refreshQueued: false, refreshTimer: null, eventsAttached: false, disposed: false };
  root.innerHTML = `
    <div class="downloads-toolbar">
      <div><span class="eyebrow">NATIVE TRANSFERS</span><h3>Download activity</h3><p class="muted">Manage downloads already known to this browser. LocalCache does not copy file contents or store download URLs.</p></div>
      <div class="downloads-toolbar-actions"><button class="button button-secondary" type="button" data-action="refresh">Refresh</button><button class="button button-secondary" type="button" data-action="folder">Open Downloads folder</button></div>
    </div>
    <div class="notice-panel downloads-permission" data-role="permission-panel">
      <div class="notice-icon">i</div><div><strong>Enable native download access</strong><p class="muted">LocalCache needs the optional Downloads permission to list, pause, resume, cancel and organize browser downloads. No website access is requested.</p><button class="button button-primary" type="button" data-action="enable">Enable download manager</button></div>
    </div>
    <div class="downloads-url-row" data-role="download-form" hidden><label for="downloads-url"><strong>Start a browser-native download</strong><small>For a direct native transfer, bypassing the LocalCache managed queue.</small></label><div class="downloads-url-controls"><input id="downloads-url" type="url" inputmode="url" placeholder="https://example.com/file.zip" autocomplete="url"><button class="button button-primary" type="button" data-action="start">Start native download</button></div></div>
    <div class="downloads-summary" data-role="summary" aria-live="polite"></div>
    <div class="downloads-list-toolbar"><div class="downloads-filters" role="group" aria-label="Filter downloads"><button class="download-filter active" type="button" data-filter="all">All</button><button class="download-filter" type="button" data-filter="in_progress">Active</button><button class="download-filter" type="button" data-filter="complete">Completed</button><button class="download-filter" type="button" data-filter="interrupted">Interrupted</button></div><button class="button button-secondary" type="button" data-action="clear-completed">Clear completed history</button></div>
    <p class="downloads-feedback muted small" data-role="feedback" role="status" aria-live="polite">Checking browser download support…</p>
    <div class="downloads-list" data-role="list"><div class="empty-state compact"><span>↓</span><h3>Checking downloads</h3><p>Reading the browser's native download history.</p></div></div>
    <p class="downloads-privacy muted tiny">Safety note: browser danger warnings are shown as reported by the browser. LocalCache does not declare a file safe, scan files for malware, or bypass browser security decisions. “Remove from list” clears the browser history entry only; it does not delete the downloaded file.</p>
  `;

  const queueManager = initializeDownloadQueueView(root, api);

  const byRole = (role) => root.querySelector(`[data-role="${role}"]`);
  const byAction = (action) => root.querySelector(`[data-action="${action}"]`);
  const feedback = (message) => { byRole('feedback').textContent = message; };

  async function permissionContains() {
    if (!capabilities.supported) return false;
    try {
      return await callWebExtensionMethod(api.permissions, 'contains', [{ permissions: ['downloads'] }], api.runtime) === true;
    } catch {
      return false;
    }
  }

  function isVisible() {
    const view = root.closest('.view');
    return document.visibilityState === 'visible' && (!view || view.classList.contains('active'));
  }

  function stopPolling() {
    if (state.refreshTimer !== null) clearInterval(state.refreshTimer);
    state.refreshTimer = null;
  }

  function updatePolling() {
    const hasActive = state.items.some((item) => item.state === 'in_progress');
    if (hasActive && isVisible() && state.refreshTimer === null) {
      state.refreshTimer = setInterval(() => refresh({ quiet: true }).catch(() => {}), POLL_INTERVAL_MS);
    } else if ((!hasActive || !isVisible()) && state.refreshTimer !== null) stopPolling();
  }

  function formatBytes(value) {
    if (!Number.isFinite(value) || value < 0) return 'Unknown size';
    if (value < 1_000) return `${Math.round(value)} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let amount = value / 1_000;
    let index = 0;
    while (amount >= 1_000 && index < units.length - 1) { amount /= 1_000; index += 1; }
    return `${amount.toFixed(amount >= 100 ? 0 : 1)} ${units[index]}`;
  }

  function formatDate(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
  }

  function statusLabel(item) {
    if (item.state === 'complete') return 'Completed';
    if (item.state === 'interrupted') return item.error ? `Interrupted · ${item.error}` : 'Interrupted';
    if (item.state === 'in_progress') return item.paused ? 'Paused' : 'Downloading';
    return 'Status unknown';
  }

  function appendAction(actions, item, type, label, enabled) {
    if (!enabled) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button-secondary download-action';
    button.textContent = label;
    button.dataset.downloadAction = type;
    button.dataset.downloadId = String(item.id);
    actions.append(button);
  }

  function renderList() {
    const list = byRole('list');
    list.replaceChildren();
    const visibleItems = state.items.filter((item) => state.filter === 'all' || item.state === state.filter);
    if (!visibleItems.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state compact';
      const icon = document.createElement('span');
      icon.textContent = '↓';
      const heading = document.createElement('h3');
      heading.textContent = state.items.length ? 'No downloads in this filter' : 'No download activity found';
      const paragraph = document.createElement('p');
      paragraph.textContent = state.items.length ? 'Choose another filter to see more items.' : 'Downloads initiated in this browser will appear here when the native API exposes them.';
      empty.append(icon, heading, paragraph);
      list.append(empty);
      return;
    }

    for (const item of visibleItems) {
      const card = document.createElement('article');
      card.className = 'download-item';
      const main = document.createElement('div');
      main.className = 'download-item-main';
      const titleRow = document.createElement('div');
      titleRow.className = 'download-title-row';
      const title = document.createElement('strong');
      title.className = 'download-filename';
      title.textContent = item.filename;
      const statePill = document.createElement('span');
      statePill.className = `download-status download-status-${item.state}`;
      statePill.textContent = item.paused ? 'PAUSED' : item.state.replace('_', ' ').toUpperCase();
      titleRow.append(title, statePill);
      const meta = document.createElement('p');
      meta.className = 'download-meta';
      meta.textContent = `${item.sourceHost} · ${formatBytes(item.bytesReceived)}${item.totalBytes >= 0 ? ` / ${formatBytes(item.totalBytes)}` : ''}${item.startTime ? ` · ${formatDate(item.startTime)}` : ''}`;
      main.append(titleRow, meta);
      if (item.state === 'in_progress' && item.progress !== null) {
        const progress = document.createElement('div');
        progress.className = 'download-progress';
        const bar = document.createElement('span');
        bar.style.width = `${item.progress.toFixed(1)}%`;
        progress.append(bar);
        const progressLabel = document.createElement('small');
        progressLabel.textContent = `${Math.round(item.progress)}%`;
        main.append(progress, progressLabel);
      }
      if (item.danger !== 'safe' && item.danger !== 'unknown' && item.danger !== 'accepted') {
        const warning = document.createElement('p');
        warning.className = 'download-warning';
        warning.textContent = `Browser safety warning: ${item.danger}. Do not open this file unless you trust its source.`;
        main.append(warning);
      }
      if (item.state === 'interrupted' && item.error) {
        const error = document.createElement('p');
        error.className = 'download-error';
        error.textContent = `Browser interruption reason: ${item.error}`;
        main.append(error);
      }
      const actions = document.createElement('div');
      actions.className = 'download-actions';
      const allowed = getAvailableDownloadActions(item, capabilities);
      appendAction(actions, item, 'pause', 'Pause', allowed.pause);
      appendAction(actions, item, 'resume', 'Resume', allowed.resume);
      appendAction(actions, item, 'cancel', 'Cancel', allowed.cancel);
      appendAction(actions, item, 'retry', 'Retry as new download', allowed.retry);
      appendAction(actions, item, 'show', 'Show in folder', allowed.show);
      appendAction(actions, item, 'erase', 'Remove from list', allowed.erase);
      card.append(main, actions);
      list.append(card);
    }
  }

  function renderSummary() {
    const active = state.items.filter((item) => item.state === 'in_progress').length;
    const completed = state.items.filter((item) => item.state === 'complete').length;
    const interrupted = state.items.filter((item) => item.state === 'interrupted').length;
    byRole('summary').innerHTML = `
      <div class="download-metric"><strong>${state.items.length}</strong><span>Recent items</span></div>
      <div class="download-metric"><strong>${active}</strong><span>Active</span></div>
      <div class="download-metric"><strong>${completed}</strong><span>Completed</span></div>
      <div class="download-metric"><strong>${interrupted}</strong><span>Interrupted</span></div>
    `;
  }

  function render() {
    byRole('permission-panel').hidden = !capabilities.supported || state.hasPermission;
    byRole('download-form').hidden = !capabilities.supported || !state.hasPermission;
    byAction('refresh').disabled = !state.hasPermission || state.loading;
    byAction('folder').disabled = !state.hasPermission || !capabilities.canShowDefaultFolder;
    byAction('clear-completed').disabled = !state.hasPermission || !capabilities.canErase || !state.items.some((item) => item.state === 'complete');
    if (!capabilities.supported) {
      byRole('permission-panel').hidden = false;
      byRole('permission-panel').querySelector('strong').textContent = 'Native Downloads API unavailable';
      byRole('permission-panel').querySelector('p').textContent = 'This browser target does not expose the Downloads API methods required by LocalCache. Use the browser’s built-in download controls; LocalCache will not request download permissions on this target.';
      byAction('enable').hidden = true;
      feedback('Download management is unavailable in this browser package.');
    } else if (state.hasPermission) {
      feedback(`Connected to this browser’s native download history. Showing at most ${DOWNLOAD_HISTORY_LIMIT} recent items. File names and source hostnames are shown; full URLs and local file paths are not exposed.`);
    } else {
      feedback('The Downloads permission is optional and has not been granted. LocalCache has not requested website access.');
    }
    renderSummary();
    renderList();
    updatePolling();
  }

  async function refresh({ quiet = false } = {}) {
    if (!capabilities.supported || state.disposed) return;
    if (state.loading) { state.refreshQueued = true; return; }
    state.loading = true;
    if (!quiet) feedback('Refreshing native download history…');
    try {
      state.hasPermission = await permissionContains();
      if (state.hasPermission) attachDownloadEvents();
      else detachDownloadEvents();
      if (!state.hasPermission) {
        state.items = [];
        render();
        return;
      }
      let rawItems;
      try {
        rawItems = await callWebExtensionMethod(api.downloads, 'search', [{ limit: DOWNLOAD_HISTORY_LIMIT, orderBy: ['-startTime'] }], api.runtime);
      } catch {
        rawItems = await callWebExtensionMethod(api.downloads, 'search', [{ limit: DOWNLOAD_HISTORY_LIMIT }], api.runtime);
      }
      state.items = (Array.isArray(rawItems) ? rawItems : [])
        .map(summarizeDownloadItem).filter(Boolean)
        .sort((a, b) => Date.parse(b.startTime || 0) - Date.parse(a.startTime || 0))
        .slice(0, DOWNLOAD_HISTORY_LIMIT);
      render();
    } catch (error) {
      feedback(`Could not read browser downloads: ${error.message}`);
    } finally {
      state.loading = false;
      byAction('refresh').disabled = !state.hasPermission;
      if (state.refreshQueued) {
        state.refreshQueued = false;
        queueMicrotask(() => refresh({ quiet: true }));
      }
    }
  }

  async function enable() {
    if (!capabilities.supported) return;
    byAction('enable').disabled = true;
    try {
      const granted = await callWebExtensionMethod(api.permissions, 'request', [{ permissions: ['downloads'] }], api.runtime);
      if (granted !== true) throw new Error('The Downloads permission was not granted. No download settings were changed.');
      await refresh();
    } catch (error) {
      feedback(error.message);
    } finally {
      byAction('enable').disabled = false;
    }
  }

  async function startDownload() {
    const input = root.querySelector('#downloads-url');
    const url = validateDownloadUrl(input.value);
    if (!url) {
      feedback('Enter a valid HTTP or HTTPS URL. URLs containing embedded usernames or passwords are not accepted.');
      input.focus();
      return;
    }
    const button = byAction('start');
    button.disabled = true;
    try {
      const id = await callWebExtensionMethod(api.downloads, 'download', [{ url, saveAs: true, conflictAction: 'uniquify' }], api.runtime);
      input.value = '';
      feedback(`Download handed to the browser. Download ID: ${id}. The browser controls destination and security prompts.`);
      await refresh({ quiet: true });
    } catch (error) {
      feedback(`The browser could not start this download: ${error.message}`);
    } finally {
      button.disabled = false;
    }
  }

  async function runAction(button) {
    const id = Number(button.dataset.downloadId);
    const action = button.dataset.downloadAction;
    const item = state.items.find((entry) => entry.id === id);
    if (!item) return;
    const allowed = getAvailableDownloadActions(item, capabilities);
    if (!allowed[action]) return;
    button.disabled = true;
    try {
      if (action === 'retry') {
        const rawItems = await callWebExtensionMethod(api.downloads, 'search', [{ id }], api.runtime);
        const original = Array.isArray(rawItems) ? rawItems[0] : null;
        const retryUrl = validateDownloadUrl(original?.url);
        if (!retryUrl || !(original?.danger === undefined || ['unknown', 'safe', 'accepted'].includes(original.danger))) {
          throw new Error('Retry is unavailable because the original URL or browser safety state could not be verified.');
        }
        await callWebExtensionMethod(api.downloads, 'download', [{ url: retryUrl, saveAs: true, conflictAction: 'uniquify' }], api.runtime);
        feedback('A new download was requested. The interrupted original has not been modified.');
      } else if (action === 'show') {
        await callWebExtensionMethod(api.downloads, 'show', [id], api.runtime);
      } else if (action === 'erase') {
        await callWebExtensionMethod(api.downloads, 'erase', [{ id }], api.runtime);
        feedback('Removed the history entry only. The downloaded file, if present, was not deleted.');
      } else {
        await callWebExtensionMethod(api.downloads, action, [id], api.runtime);
        feedback(`${action[0].toUpperCase()}${action.slice(1)} request sent to the browser.`);
      }
      await refresh({ quiet: true });
    } catch (error) {
      feedback(`Could not ${action} this download: ${error.message}`);
      await refresh({ quiet: true });
    } finally {
      button.disabled = false;
    }
  }

  async function clearCompleted() {
    const completed = state.items.filter((item) => item.state === 'complete');
    if (!completed.length) return;
    if (!window.confirm(`Remove ${completed.length} completed download history entries from this list? Downloaded files will remain on disk.`)) return;
    try {
      for (const item of completed) await callWebExtensionMethod(api.downloads, 'erase', [{ id: item.id }], api.runtime);
      feedback(`Removed ${completed.length} completed history entries. Downloaded files were not deleted.`);
      await refresh({ quiet: true });
    } catch (error) {
      feedback(`Could not clear completed history: ${error.message}`);
      await refresh({ quiet: true });
    }
  }

  root.addEventListener('click', (event) => {
    const actionButton = event.target.closest('[data-action]');
    if (actionButton && root.contains(actionButton)) {
      const action = actionButton.dataset.action;
      if (action === 'enable') void enable();
      else if (action === 'refresh') void refresh();
      else if (action === 'folder') {
        callWebExtensionMethod(api.downloads, 'showDefaultFolder', [], api.runtime)
          .catch((error) => feedback(`Could not open Downloads folder: ${error.message}`));
      } else if (action === 'start') void startDownload();
      else if (action === 'clear-completed') void clearCompleted();
      return;
    }
    const itemButton = event.target.closest('[data-download-action]');
    if (itemButton && root.contains(itemButton)) void runAction(itemButton);
    const filterButton = event.target.closest('[data-filter]');
    if (filterButton && root.contains(filterButton)) {
      state.filter = filterButton.dataset.filter;
      root.querySelectorAll('[data-filter]').forEach((button) => button.classList.toggle('active', button === filterButton));
      renderList();
    }
  });
  root.querySelector('#downloads-url').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); void startDownload(); }
  });

  const onCreated = () => { void refresh({ quiet: true }); };
  const onChanged = () => { void refresh({ quiet: true }); };
  function attachDownloadEvents() {
    if (state.eventsAttached) return;
    try { api.downloads?.onCreated?.addListener?.(onCreated); } catch { /* Some browsers expose only a partial event surface. */ }
    try { api.downloads?.onChanged?.addListener?.(onChanged); } catch { /* Some browsers expose only a partial event surface. */ }
    state.eventsAttached = true;
  }
  function detachDownloadEvents() {
    if (!state.eventsAttached) return;
    try { api.downloads?.onCreated?.removeListener?.(onCreated); } catch { /* permission may already be revoked */ }
    try { api.downloads?.onChanged?.removeListener?.(onChanged); } catch { /* permission may already be revoked */ }
    state.eventsAttached = false;
  }
  const onPermissionChange = () => { void refresh({ quiet: true }); };
  try { api.permissions?.onAdded?.addListener?.(onPermissionChange); } catch { /* optional API */ }
  try { api.permissions?.onRemoved?.addListener?.(onPermissionChange); } catch { /* optional API */ }
  const onVisibilityChange = () => updatePolling();
  document.addEventListener('visibilitychange', onVisibilityChange);

  render();
  void refresh();
  return {
    refresh,
    setVisible(visible) {
      if (visible) void refresh({ quiet: true });
      else stopPolling();
    },
    dispose() {
      state.disposed = true;
      stopPolling();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      try { api.permissions?.onAdded?.removeListener?.(onPermissionChange); } catch { /* no-op */ }
      try { api.permissions?.onRemoved?.removeListener?.(onPermissionChange); } catch { /* no-op */ }
      detachDownloadEvents();
      queueManager.dispose();
    }
  };
}
