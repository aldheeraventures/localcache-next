import {
  filterDownloads,
  formatBytes,
  formatDownloadDate,
  getDownloadActions,
  getDownloadCounts,
  hasBrowserSafetyWarning,
  summarizeDownloadItem
} from './download-model.js';
import { invokeDownloadsMethod } from './downloads-api.js';

const MAX_HISTORY_ITEMS = 100;
const PROGRESS_REFRESH_MS = 2000;
const state = {
  items: [],
  filter: 'all',
  query: '',
  loading: false,
  refreshQueued: false,
  refreshTimer: null
};

const elements = {
  refresh: document.querySelector('#refresh'),
  folder: document.querySelector('#open-folder'),
  clearCompleted: document.querySelector('#clear-completed'),
  search: document.querySelector('#search'),
  list: document.querySelector('#download-list'),
  status: document.querySelector('#status'),
  countTotal: document.querySelector('#count-total'),
  countActive: document.querySelector('#count-active'),
  countComplete: document.querySelector('#count-complete'),
  countInterrupted: document.querySelector('#count-interrupted')
};

function setStatus(message, isError = false) {
  elements.status.textContent = message;
  elements.status.classList.toggle('is-error', isError);
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function makeButton(id, action, label) {
  const button = makeElement('button', 'button button-quiet', label);
  button.type = 'button';
  button.dataset.downloadId = String(id);
  button.dataset.downloadAction = action;
  return button;
}

function renderItem(item) {
  const card = makeElement('article', 'download-card');
  const main = makeElement('div', 'download-main');
  const heading = makeElement('div', 'download-heading');
  const title = makeElement('strong', 'download-name', item.filename);
  const stateLabel = item.paused ? 'Paused' : item.state === 'in_progress'
    ? 'Downloading'
    : item.state === 'complete' ? 'Completed' : 'Interrupted';
  const badge = makeElement('span', `download-badge ${item.state === 'in_progress' ? 'active' : item.state}`, stateLabel);
  heading.append(title, badge);

  const details = [item.sourceHost, `${formatBytes(item.receivedBytes)} received`];
  if (item.totalBytes >= 0) details.push(`${formatBytes(item.totalBytes)} total`);
  const date = formatDownloadDate(item.startTime);
  if (date) details.push(date);
  main.append(heading, makeElement('p', 'download-meta', details.join(' · ')));

  if (item.state === 'in_progress' && item.progress !== null) {
    const progressRow = makeElement('div', 'download-progress');
    const progress = document.createElement('progress');
    progress.max = 100;
    progress.value = item.progress;
    progress.setAttribute('aria-label', `Download progress ${Math.round(item.progress)} percent`);
    progressRow.append(progress, makeElement('span', '', `${Math.round(item.progress)}%`));
    main.append(progressRow);
  }

  if (hasBrowserSafetyWarning(item)) {
    const warning = makeElement('p', 'download-warning', `Chrome safety warning: ${item.danger}. Do not open this file unless you trust its source.`);
    warning.setAttribute('role', 'note');
    main.append(warning);
  }
  if (item.state === 'interrupted' && item.error) {
    main.append(makeElement('p', 'download-error', `Browser interruption code: ${item.error}`));
  }

  const actions = makeElement('div', 'download-actions');
  const labels = {
    pause: 'Pause',
    resume: 'Resume',
    cancel: 'Cancel',
    show: 'Show in folder',
    erase: 'Remove from history'
  };
  for (const action of getDownloadActions(item)) actions.append(makeButton(item.id, action, labels[action]));
  card.append(main, actions);
  return card;
}

function render() {
  const counts = getDownloadCounts(state.items);
  elements.countTotal.textContent = String(counts.total);
  elements.countActive.textContent = String(counts.active);
  elements.countComplete.textContent = String(counts.complete);
  elements.countInterrupted.textContent = String(counts.interrupted);
  elements.clearCompleted.disabled = counts.complete === 0;

  const visible = filterDownloads(state.items, state.filter, state.query);
  elements.list.replaceChildren();
  if (visible.length === 0) {
    const empty = makeElement('div', 'empty-state');
    empty.append(
      makeElement('span', 'empty-mark', '↓'),
      makeElement('h2', '', state.items.length ? 'No matching downloads' : 'No recent downloads'),
      makeElement('p', '', state.items.length
        ? 'Try another filter or a shorter search.'
        : 'Downloads handled by Chrome will appear here. This companion does not intercept or start transfers.')
    );
    elements.list.append(empty);
  } else {
    const fragment = document.createDocumentFragment();
    for (const item of visible) fragment.append(renderItem(item));
    elements.list.append(fragment);
  }
  updateProgressPolling();
}

function sortNewestFirst(items) {
  return [...items].sort((a, b) => {
    const aTime = Date.parse(a.startTime || '') || 0;
    const bTime = Date.parse(b.startTime || '') || 0;
    return bTime - aTime;
  });
}

async function refresh({ quiet = false } = {}) {
  if (state.loading) {
    state.refreshQueued = true;
    return;
  }
  state.loading = true;
  elements.refresh.disabled = true;
  if (!quiet) setStatus('Refreshing Chrome download history…');

  try {
    let rawItems;
    try {
      rawItems = await invokeDownloadsMethod(chrome.downloads, chrome.runtime, 'search', [
        { limit: MAX_HISTORY_ITEMS, orderBy: ['-startTime'] }
      ]);
    } catch {
      // Some compatible implementations may not support orderBy. Sorting is
      // performed locally after retrieval, so the fallback remains accurate.
      rawItems = await invokeDownloadsMethod(chrome.downloads, chrome.runtime, 'search', [
        { limit: MAX_HISTORY_ITEMS }
      ]);
    }

    state.items = sortNewestFirst((Array.isArray(rawItems) ? rawItems : [])
      .map(summarizeDownloadItem)
      .filter(Boolean))
      .slice(0, MAX_HISTORY_ITEMS);
    setStatus(`Showing up to ${MAX_HISTORY_ITEMS} recent downloads from this browser. Details remain local.`);
    render();
  } catch (error) {
    setStatus(`Could not read browser download history: ${error?.message || 'Unknown error'}`, true);
  } finally {
    state.loading = false;
    elements.refresh.disabled = false;
    if (state.refreshQueued) {
      state.refreshQueued = false;
      queueMicrotask(() => void refresh({ quiet: true }));
    }
  }
}

async function runItemAction(button) {
  const id = Number(button.dataset.downloadId);
  const action = button.dataset.downloadAction;
  const item = state.items.find((entry) => entry.id === id);
  if (!item || !getDownloadActions(item).includes(action)) return;

  button.disabled = true;
  try {
    if (action === 'show') {
      // Invoked directly from the user click; the extension never opens files itself.
      await invokeDownloadsMethod(chrome.downloads, chrome.runtime, 'show', [id]);
      setStatus('Asked Chrome to reveal the completed file in its folder.');
    } else if (action === 'erase') {
      await invokeDownloadsMethod(chrome.downloads, chrome.runtime, 'erase', [{ id }]);
      setStatus('Removed the browser history entry. The downloaded file was not deleted.');
    } else {
      await invokeDownloadsMethod(chrome.downloads, chrome.runtime, action, [id]);
      setStatus(`${action[0].toUpperCase()}${action.slice(1)} request sent to Chrome.`);
    }
    await refresh({ quiet: true });
  } catch (error) {
    setStatus(`Could not ${action} this download: ${error?.message || 'Unknown browser error'}`, true);
    await refresh({ quiet: true });
  } finally {
    button.disabled = false;
  }
}

async function clearCompletedHistory() {
  const completed = state.items.filter((item) => item.state === 'complete');
  if (!completed.length) return;
  const accepted = window.confirm(
    `Remove ${completed.length} completed entries from Chrome's download history? The downloaded files will remain on disk.`
  );
  if (!accepted) return;

  elements.clearCompleted.disabled = true;
  try {
    for (const item of completed) {
      await invokeDownloadsMethod(chrome.downloads, chrome.runtime, 'erase', [{ id: item.id }]);
    }
    setStatus(`Removed ${completed.length} completed history entries. No downloaded files were deleted.`);
    await refresh({ quiet: true });
  } catch (error) {
    setStatus(`Could not clear all completed history entries: ${error?.message || 'Unknown browser error'}`, true);
    await refresh({ quiet: true });
  } finally {
    elements.clearCompleted.disabled = false;
  }
}

function updateProgressPolling() {
  const hasActive = state.items.some((item) => item.state === 'in_progress');
  const shouldPoll = hasActive && document.visibilityState === 'visible';
  if (shouldPoll && state.refreshTimer === null) {
    state.refreshTimer = window.setInterval(() => void refresh({ quiet: true }), PROGRESS_REFRESH_MS);
  } else if (!shouldPoll && state.refreshTimer !== null) {
    window.clearInterval(state.refreshTimer);
    state.refreshTimer = null;
  }
}

function onDownloadEvent() {
  // Chrome's onChanged event does not fire for bytesReceived or
  // estimatedEndTime, so active items are also refreshed while this tab is
  // visible to keep progress indicators current.
  void refresh({ quiet: true });
}

function bindEvents() {
  elements.refresh.addEventListener('click', () => void refresh());
  elements.folder.addEventListener('click', () => {
    try {
      const result = invokeDownloadsMethod(chrome.downloads, chrome.runtime, 'showDefaultFolder');
      result.then(() => setStatus('Asked Chrome to open the Downloads folder.'))
        .catch((error) => setStatus(`Could not open the Downloads folder: ${error.message}`, true));
    } catch (error) {
      setStatus(`Could not open the Downloads folder: ${error.message}`, true);
    }
  });
  elements.clearCompleted.addEventListener('click', () => void clearCompletedHistory());
  elements.search.addEventListener('input', () => {
    state.query = elements.search.value;
    render();
  });

  document.querySelectorAll('[data-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      state.filter = button.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach((candidate) => {
        const active = candidate === button;
        candidate.classList.toggle('is-active', active);
        candidate.setAttribute('aria-pressed', String(active));
      });
      render();
    });
  });

  elements.list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-download-action]');
    if (button && elements.list.contains(button)) void runItemAction(button);
  });
  document.addEventListener('visibilitychange', updateProgressPolling);
  chrome.downloads.onCreated.addListener(onDownloadEvent);
  chrome.downloads.onChanged.addListener(onDownloadEvent);
  chrome.downloads.onErased.addListener(onDownloadEvent);
}

bindEvents();
void refresh();
