const DOWNLOAD_STATES = new Set(['in_progress', 'complete', 'interrupted']);
const SAFE_DANGER_VALUES = new Set(['safe', 'accepted', 'unknown']);

function cleanText(value, limit = 180) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, limit);
}

function safeFilename(rawPath, id) {
  const normalized = String(rawPath ?? '').replace(/\\/g, '/');
  const candidate = normalized.split('/').filter(Boolean).at(-1) ?? '';
  return cleanText(candidate, 180) || `Download ${id}`;
}

function safeHost(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return 'Local or unknown source';
    return cleanText(parsed.hostname, 253) || 'Unknown source';
  } catch {
    return 'Local or unknown source';
  }
}

function safeErrorCode(value) {
  const candidate = cleanText(value, 80);
  return /^[A-Z0-9_]+$/.test(candidate) ? candidate : '';
}

export function summarizeDownloadItem(item) {
  if (!item || !Number.isSafeInteger(item.id) || item.id < 0) return null;
  if (item.incognito === true) return null;
  if (!DOWNLOAD_STATES.has(item.state)) return null;

  const receivedBytes = Number.isFinite(item.bytesReceived) && item.bytesReceived >= 0
    ? item.bytesReceived
    : 0;
  const totalBytes = Number.isFinite(item.totalBytes) && item.totalBytes >= 0
    ? item.totalBytes
    : -1;
  const progress = totalBytes > 0
    ? Math.max(0, Math.min(100, (receivedBytes / totalBytes) * 100))
    : null;
  const danger = cleanText(item.danger || 'unknown', 48).toLowerCase();

  // Intentionally omit full URL, referrer, absolute local path, headers,
  // cookies and other raw DownloadItem fields from the UI-facing object.
  return Object.freeze({
    id: item.id,
    filename: safeFilename(item.filename, item.id),
    sourceHost: safeHost(item.finalUrl || item.url),
    state: item.state,
    paused: item.paused === true,
    canResume: item.canResume === true,
    receivedBytes,
    totalBytes,
    progress,
    danger,
    error: safeErrorCode(item.error),
    startTime: cleanText(item.startTime, 40),
    endTime: cleanText(item.endTime, 40)
  });
}

export function getDownloadActions(item) {
  if (!item || !DOWNLOAD_STATES.has(item.state)) return [];
  const actions = [];
  if (item.state === 'in_progress') {
    actions.push(item.paused ? 'resume' : 'pause', 'cancel');
  } else if (item.state === 'interrupted') {
    if (item.canResume) actions.push('resume');
    actions.push('erase');
  } else if (item.state === 'complete') {
    actions.push('show', 'erase');
  }
  return actions;
}

export function filterDownloads(items, filter = 'all', query = '') {
  const normalizedQuery = cleanText(query, 120).toLocaleLowerCase();
  return (Array.isArray(items) ? items : []).filter((item) => {
    if (filter === 'active' && item.state !== 'in_progress') return false;
    if (filter === 'complete' && item.state !== 'complete') return false;
    if (filter === 'interrupted' && item.state !== 'interrupted') return false;
    if (filter !== 'all' && !['active', 'complete', 'interrupted'].includes(filter)) return false;
    if (!normalizedQuery) return true;
    return `${item.filename} ${item.sourceHost} ${item.state} ${item.error}`
      .toLocaleLowerCase()
      .includes(normalizedQuery);
  });
}

export function getDownloadCounts(items) {
  const safeItems = Array.isArray(items) ? items : [];
  return Object.freeze({
    total: safeItems.length,
    active: safeItems.filter((item) => item.state === 'in_progress').length,
    complete: safeItems.filter((item) => item.state === 'complete').length,
    interrupted: safeItems.filter((item) => item.state === 'interrupted').length
  });
}

export function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return 'Size unknown';
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let amount = value / 1024;
  let index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index += 1;
  }
  return `${amount.toFixed(amount >= 100 ? 0 : 1)} ${units[index]}`;
}

export function formatDownloadDate(value) {
  if (typeof value !== 'string' || !value) return '';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toLocaleString();
}

export function hasBrowserSafetyWarning(item) {
  return Boolean(item && !SAFE_DANGER_VALUES.has(item.danger || 'unknown'));
}
