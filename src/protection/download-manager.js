export const DOWNLOAD_HISTORY_LIMIT = 100;

const SAFE_DANGER_STATES = new Set(['safe', 'accepted']);
const WEB_PROTOCOLS = new Set(['http:', 'https:']);
const SYNCHRONOUS_VOID_METHODS = new Set(['show', 'showDefaultFolder']);

export function supportsDownloadsApi(api) {
  return typeof api?.downloads?.search === 'function'
    && typeof api?.downloads?.download === 'function';
}

export function getDownloadApiCapabilities(api) {
  const downloads = api?.downloads;
  return Object.freeze({
    supported: supportsDownloadsApi(api),
    canPause: typeof downloads?.pause === 'function',
    canResume: typeof downloads?.resume === 'function',
    canCancel: typeof downloads?.cancel === 'function',
    canErase: typeof downloads?.erase === 'function',
    canShow: typeof downloads?.show === 'function',
    canShowDefaultFolder: typeof downloads?.showDefaultFolder === 'function',
    hasEvents: typeof downloads?.onCreated?.addListener === 'function'
      || typeof downloads?.onChanged?.addListener === 'function'
  });
}

export function validateDownloadUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 8_192) return null;
  try {
    const url = new URL(value.trim());
    if (!WEB_PROTOCOLS.has(url.protocol) || !url.hostname || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function safeFilename(value, id) {
  if (typeof value !== 'string' || !value.trim()) return `Download ${id}`;
  const basename = value.split(/[\\/]/).filter(Boolean).at(-1) ?? `Download ${id}`;
  const cleaned = basename.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (cleaned || `Download ${id}`).slice(0, 180);
}

function safeHost(value) {
  try {
    const url = new URL(value);
    return WEB_PROTOCOLS.has(url.protocol) ? url.hostname.toLowerCase().slice(0, 253) : 'Unknown source';
  } catch {
    return 'Unknown source';
  }
}

export function summarizeDownloadItem(item) {
  if (!item || !Number.isSafeInteger(item.id) || item.id < 0) return null;
  const received = Number.isFinite(item.bytesReceived) && item.bytesReceived >= 0 ? item.bytesReceived : 0;
  const total = Number.isFinite(item.totalBytes) && item.totalBytes >= 0 ? item.totalBytes : -1;
  const progress = total > 0 ? Math.max(0, Math.min(100, (received / total) * 100)) : null;
  const state = ['in_progress', 'complete', 'interrupted'].includes(item.state) ? item.state : 'unknown';
  return Object.freeze({
    id: item.id,
    filename: safeFilename(item.filename, item.id),
    sourceHost: safeHost(item.url),
    state,
    paused: item.paused === true,
    canResume: item.canResume === true,
    bytesReceived: received,
    totalBytes: total,
    progress,
    danger: typeof item.danger === 'string' ? item.danger.slice(0, 48) : 'unknown',
    error: typeof item.error === 'string' ? item.error.slice(0, 64) : '',
    mime: typeof item.mime === 'string' ? item.mime.slice(0, 120) : '',
    startTime: typeof item.startTime === 'string' ? item.startTime : '',
    endTime: typeof item.endTime === 'string' ? item.endTime : '',
    estimatedEndTime: typeof item.estimatedEndTime === 'string' ? item.estimatedEndTime : '',
    exists: item.exists === true,
    // Boolean only; the actual signed URL is fetched afresh after an explicit Retry click.
    retryTargetAvailable: Boolean(validateDownloadUrl(item.url))
  });
}

export function canRetryDownload(item) {
  return Boolean(item
    && item.state === 'interrupted'
    && item.retryTargetAvailable === true
    && (item.danger === 'unknown' || SAFE_DANGER_STATES.has(item.danger)));
}

export function getAvailableDownloadActions(item, capabilities) {
  return Object.freeze({
    pause: capabilities?.canPause === true && item?.state === 'in_progress' && item.paused !== true,
    resume: capabilities?.canResume === true && (item?.paused === true || item?.canResume === true),
    cancel: capabilities?.canCancel === true && item?.state === 'in_progress',
    retry: canRetryDownload(item),
    show: capabilities?.canShow === true && item?.state === 'complete' && item.exists === true,
    erase: capabilities?.canErase === true
  });
}

// Promise/callback bridge for Chromium/Opera callback APIs and Firefox-style Promise APIs.
export function callWebExtensionMethod(namespace, methodName, args = [], runtime = null) {
  const method = namespace?.[methodName];
  if (typeof method !== 'function') return Promise.reject(new Error(`This browser does not support ${methodName}().`));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    const callback = (value) => {
      const lastError = runtime?.lastError;
      if (lastError) finish(reject, new Error(lastError.message || String(lastError)));
      else finish(resolve, value);
    };
    let result;
    try {
      result = method.call(namespace, ...args, callback);
    } catch (callbackError) {
      try {
        result = method.call(namespace, ...args);
      } catch (promiseError) {
        finish(reject, promiseError ?? callbackError);
        return;
      }
    }
    if (result && typeof result.then === 'function') {
      result.then((value) => finish(resolve, value), (error) => finish(reject, error));
    } else if (SYNCHRONOUS_VOID_METHODS.has(methodName) || result !== undefined) {
      finish(resolve, result);
    }
  });
}
