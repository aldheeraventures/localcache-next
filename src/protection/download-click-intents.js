import { isSensitiveDownloadUrl } from './download-queue.js';
import { normalizeDestination } from './click-intent.js';

const MAX_PENDING_CLICKS = 128;
const MAX_PENDING_REQUESTS = 256;
const MAX_REDIRECTS = 12;
const CLICK_WINDOW_MS = 5_000;
const CLICK_REQUEST_WINDOW_MS = 120;
const EARLY_REQUEST_WINDOW_MS = CLICK_REQUEST_WINDOW_MS;
const DOWNLOAD_START_MATCH_WINDOW_MS = 5_000;
const DOWNLOAD_PATH = /\.(?:zip|rar|7z|tar|gz|bz2|xz|pdf|docx?|xlsx?|pptx?|apk|aab|exe|msi|dmg|pkg|iso|img|mp3|wav|mp4|m4v|mov|avi|csv|json|xml|txt|epub|torrent)$/i;

function isEligibleRequestType(type) {
  return type === 'main_frame' || type === 'other';
}

function parseStartTime(value) {
  if (typeof value !== 'string' || !value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export class DownloadClickIntentRegistry {
  constructor({ now = () => Date.now(), ttlMs = CLICK_WINDOW_MS, maxClicks = MAX_PENDING_CLICKS } = {}) {
    this.now = now;
    this.ttlMs = ttlMs;
    this.maxClicks = maxClicks;
    this.clicks = new Map();
    this.requests = new Map();
    // Chrome's DownloadItem has no tabId. Keep a bounded request ledger so the
    // item can be associated by exact original URL, start time and redirect
    // chain. Competing same-URL requests make the handoff ambiguous and fail closed.
    this.requestRecords = new Map();
  }

  record({ tabId, frameId, url, elementKey, incognito, sourceUrl, timestamp = this.now() }) {
    const normalized = normalizeDestination(url);
    let sourceProtocol = '';
    let destinationProtocol = '';
    try { sourceProtocol = new URL(sourceUrl).protocol; destinationProtocol = new URL(normalized).protocol; } catch { return false; }
    if (incognito !== false || !Number.isSafeInteger(tabId) || tabId < 0 || frameId !== 0
      || !normalized || typeof elementKey !== 'string' || !/^[a-f0-9-]{16,80}$/i.test(elementKey)
      || isSensitiveDownloadUrl(sourceUrl) || isSensitiveDownloadUrl(normalized)
      || (sourceProtocol === 'https:' && destinationProtocol !== 'https:')
      || !Number.isFinite(timestamp)) return false;
    this.prune(timestamp);
    const duplicate = [...this.clicks.values()].filter((click) => click.tabId === tabId
      && click.frameId === frameId && click.url === normalized && Math.abs(timestamp - click.timestamp) < 600);
    if (duplicate.length) {
      for (const click of duplicate) click.ambiguous = true;
      return false;
    }
    if (this.clicks.size >= this.maxClicks) this.evictOldest();
    const id = `${tabId}:${frameId}:${elementKey}:${timestamp}`;
    const click = {
      id, tabId, frameId, url: normalized, elementKey,
      timestamp, requestId: null, requestTimestamp: null, ambiguous: false
    };
    this.clicks.set(id, click);

    // Reconcile the small race where the default browser click starts its GET
    // before the content-script message reaches the extension background.
    const early = [...this.requestRecords.values()].filter((request) => request.tabId === tabId
      && request.frameId === frameId && request.url === normalized
      && Math.abs(timestamp - request.timestamp) <= EARLY_REQUEST_WINDOW_MS);
    if (early.length === 1 && !early[0].ambiguous) {
      this.bindRequest(click, early[0]);
    } else if (early.length > 1) {
      click.ambiguous = true;
      for (const request of early) request.ambiguous = true;
    }
    return true;
  }

  bindRequest(click, request) {
    if (!click || !request || click.ambiguous || request.ambiguous) return false;
    if (click.requestId !== null) {
      click.ambiguous = true;
      request.ambiguous = true;
      const prior = this.requestRecords.get(click.requestId);
      if (prior) prior.ambiguous = true;
      this.requests.delete(click.requestId);
      return false;
    }
    click.requestId = request.requestId;
    click.requestTimestamp = request.timestamp;
    request.clickId = click.id;
    this.requests.set(request.requestId, click.id);
    return true;
  }

  registerRequest(details) {
    const timestamp = Number.isFinite(details?.timeStamp) ? details.timeStamp : this.now();
    const url = normalizeDestination(details?.url);
    if (!url || typeof details?.requestId !== 'string' || !details.requestId
      || !Number.isSafeInteger(details?.tabId) || details.tabId < 0
      || details.frameId !== 0 || details.method !== 'GET'
      || !isEligibleRequestType(details.type)) return false;
    this.prune(timestamp);
    if (isSensitiveDownloadUrl(url)) return false;

    const matches = [...this.clicks.values()].filter((click) => click.tabId === details.tabId
      && click.frameId === details.frameId && click.url === url
      && Math.abs(timestamp - click.timestamp) <= CLICK_REQUEST_WINDOW_MS);
    const pendingSameUrlIntent = [...this.clicks.values()].some((click) => click.url === url
      && Math.abs(timestamp - click.timestamp) <= this.ttlMs);
    const candidateDownload = DOWNLOAD_PATH.test(new URL(url).pathname) || pendingSameUrlIntent;

    // Keep only file-looking requests or requests that overlap an active exact
    // click intent. This also records same-URL competitors from other tabs so a
    // DownloadItem cannot be guessed onto the wrong tab when its API omits tabId.
    let record = null;
    if (candidateDownload) {
      if (this.requestRecords.size >= MAX_PENDING_REQUESTS) {
        const oldest = [...this.requestRecords.values()].sort((a, b) => a.timestamp - b.timestamp)[0];
        if (oldest) this.requestRecords.delete(oldest.requestId);
      }
      record = {
        requestId: details.requestId, tabId: details.tabId, frameId: details.frameId,
        url, timestamp, clickId: null, redirects: [], ambiguous: false
      };
      this.requestRecords.set(details.requestId, record);
    }

    if (matches.length !== 1) {
      for (const click of matches) click.ambiguous = true;
      return false;
    }
    const click = matches[0];
    if (!record) return false;
    return this.bindRequest(click, record);
  }

  recordRedirect(details) {
    const request = this.requestRecords.get(details?.requestId);
    const from = normalizeDestination(details?.url);
    const to = normalizeDestination(details?.redirectUrl);
    if (!request || !from || !to || request.ambiguous || request.redirects.length >= MAX_REDIRECTS) return false;
    const lastUrl = request.redirects.at(-1) ?? request.url;
    if (from !== lastUrl) {
      request.ambiguous = true;
      const click = request.clickId ? this.clicks.get(request.clickId) : null;
      if (click) click.ambiguous = true;
      return false;
    }
    if (new URL(from).protocol === 'https:' && new URL(to).protocol !== 'https:') {
      const click = request.clickId ? this.clicks.get(request.clickId) : null;
      if (click) this.remove(click.id);
      request.ambiguous = true;
      return false;
    }
    request.redirects.push(to);
    return true;
  }

  hasPendingRequestCandidate(item) {
    const url = normalizeDestination(item?.url);
    const startedAt = parseStartTime(item?.startTime);
    if (!url || !Number.isSafeInteger(item?.id) || startedAt === null || item.state !== 'in_progress'
      || !['safe', 'accepted', 'unknown', undefined].includes(item.danger)) return false;
    const itemFinalUrl = normalizeDestination(item.finalUrl);
    const candidates = [...this.requestRecords.values()].filter((request) => !request.ambiguous
      && request.url === url
      && Math.abs(startedAt - request.timestamp) <= DOWNLOAD_START_MATCH_WINDOW_MS
      && (!itemFinalUrl || itemFinalUrl === (request.redirects.at(-1) ?? request.url)));
    return candidates.length === 1 && !candidates[0].clickId;
  }

  matchDownload(item) {
    const now = this.now();
    this.prune(now);
    const url = normalizeDestination(item?.url);
    const startedAt = parseStartTime(item?.startTime);
    if (!url || !Number.isSafeInteger(item?.id) || item.id < 0 || startedAt === null
      || item.state !== 'in_progress' || !['safe', 'accepted', 'unknown', undefined].includes(item.danger)) return null;

    const itemFinalUrl = normalizeDestination(item.finalUrl);
    const requestCandidates = [...this.requestRecords.values()].filter((request) => !request.ambiguous
      && request.url === url
      && Math.abs(startedAt - request.timestamp) <= DOWNLOAD_START_MATCH_WINDOW_MS
      && (!itemFinalUrl || itemFinalUrl === (request.redirects.at(-1) ?? request.url)));

    // A DownloadItem does not carry tabId or webRequest requestId. If two
    // requests could explain it (including a same-URL request from another tab),
    // there is no safe causal join, so leave the native transfer alone.
    if (requestCandidates.length !== 1) {
      for (const request of requestCandidates) {
        request.ambiguous = true;
        const click = request.clickId ? this.clicks.get(request.clickId) : null;
        if (click) click.ambiguous = true;
      }
      return null;
    }

    const request = requestCandidates[0];
    const click = request.clickId ? this.clicks.get(request.clickId) : null;
    if (!click || click.ambiguous || click.requestId !== request.requestId
      || click.tabId !== request.tabId || click.frameId !== request.frameId
      || Math.abs(startedAt - click.timestamp) > this.ttlMs) {
      this.requestRecords.delete(request.requestId);
      return null;
    }

    const observedFinalUrl = request.redirects.at(-1) ?? click.url;
    if (itemFinalUrl && itemFinalUrl !== observedFinalUrl) {
      this.remove(click.id);
      this.requestRecords.delete(request.requestId);
      return null;
    }
    const finalUrl = itemFinalUrl ?? observedFinalUrl;
    if (isSensitiveDownloadUrl(finalUrl)) {
      this.remove(click.id);
      this.requestRecords.delete(request.requestId);
      return null;
    }
    const result = Object.freeze({
      id: click.id,
      url: click.url,
      finalUrl,
      redirectChain: [click.url, ...request.redirects],
      sourceTabId: click.tabId,
      sourceFrameId: click.frameId,
      sourceElementKey: click.elementKey,
      nativeDownloadId: item.id
    });
    this.remove(click.id);
    this.requestRecords.delete(request.requestId);
    return result;
  }

  remove(id) {
    const click = this.clicks.get(id);
    if (!click) return false;
    this.requests.delete(click.requestId);
    const request = click.requestId ? this.requestRecords.get(click.requestId) : null;
    if (request) request.clickId = null;
    this.clicks.delete(id);
    return true;
  }

  removeRequest(requestId) {
    const clickId = this.requests.get(requestId);
    this.requestRecords.delete(requestId);
    if (!clickId) return false;
    this.remove(clickId);
    return true;
  }

  removeTab(tabId) {
    for (const [id, click] of this.clicks) if (click.tabId === tabId) this.remove(id);
    for (const [requestId, request] of this.requestRecords) {
      if (request.tabId === tabId) this.requestRecords.delete(requestId);
    }
  }

  prune(timestamp = this.now()) {
    for (const [id, click] of this.clicks) {
      if (timestamp - click.timestamp > this.ttlMs) this.remove(id);
    }
    for (const [requestId, request] of this.requestRecords) {
      if (timestamp - request.timestamp > this.ttlMs) this.requestRecords.delete(requestId);
    }
  }


  clear() {
    this.clicks.clear();
    this.requests.clear();
    this.requestRecords.clear();
  }

  evictOldest() {
    const oldest = [...this.clicks.values()].sort((a, b) => a.timestamp - b.timestamp)[0];
    if (oldest) this.remove(oldest.id);
  }
}
