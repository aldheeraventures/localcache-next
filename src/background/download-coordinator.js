import { InstallIdentityStore } from '../core/install-identity.js';
import { callWebExtensionMethod } from '../protection/download-manager.js';
import { DownloadJobStore } from '../protection/download-job-store.js';
import { DownloadClickIntentRegistry } from '../protection/download-click-intents.js';
import { fetchValidatedSegment, probeRangeSupport } from '../protection/download-transfer.js';
import {
  DOWNLOAD_JOB_CONCURRENCY,
  DOWNLOAD_SEGMENT_CONCURRENCY,
  buildPublicDownloadJob,
  classifyTransferFailure,
  createDownloadSegmentRanges,
  isSensitiveDownloadUrl
} from '../protection/download-queue.js';
import { IncrementalSha256 } from '../protection/download-digest.js';

export const DOWNLOAD_SETTINGS_KEY = 'localcache.next.download-settings.v1';
export const DOWNLOAD_QUEUE_ALARM = 'localcache-next-download-queue-recovery';
const HOST_PERMISSION_SCHEMES = new Set(['http:', 'https:']);
const WEB_REQUEST_FILTER = { urls: ['http://*/*', 'https://*/*'] };
const PENDING_NATIVE_DOWNLOAD_TTL_MS = 2_000;
const MAX_PENDING_NATIVE_DOWNLOADS = 32;

function originPermission(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!HOST_PERMISSION_SCHEMES.has(url.protocol)) return null;
    return `${url.protocol}//${url.hostname}/*`;
  } catch { return null; }
}

export async function hasStorageBudget(requiredBytes, storageManager = globalThis.navigator?.storage) {
  if (!Number.isSafeInteger(requiredBytes) || requiredBytes < 1 || typeof storageManager?.estimate !== 'function') return false;
  try {
    const estimate = await storageManager.estimate();
    if (!Number.isFinite(estimate?.quota) || !Number.isFinite(estimate?.usage)
      || estimate.quota <= 0 || estimate.usage < 0 || estimate.usage > estimate.quota) return false;
    const reserve = Math.max(5 * 1024 * 1024, Math.ceil(requiredBytes * 0.15));
    return estimate.quota - estimate.usage >= requiredBytes + reserve;
  } catch { return false; }
}

function safeError(error) {
  return String(error?.message ?? 'The download could not be completed.').replace(/https?:\/\/[^\s]+/gi, '[URL]').slice(0, 240);
}

async function readStorage(storage, key, runtime) {
  const result = await callWebExtensionMethod(storage, 'get', [key], runtime);
  return result?.[key] ?? null;
}

async function writeStorage(storage, value, runtime) {
  await callWebExtensionMethod(storage, 'set', [value], runtime);
}

export class DownloadCoordinator {
  constructor({ api = globalThis.browser ?? globalThis.chrome, installIdentity = null, jobStore = null, clickRegistry = null, now = () => Date.now(), fetchImpl = globalThis.fetch } = {}) {
    this.api = api;
    this.now = now;
    this.fetchImpl = fetchImpl;
    this.installIdentity = installIdentity ?? (!jobStore ? new InstallIdentityStore({ storageArea: api.storage.local }) : null);
    this.jobs = jobStore ?? new DownloadJobStore({ getInstallCode: () => this.installIdentity.getOrCreate() });
    this.clicks = clickRegistry ?? new DownloadClickIntentRegistry({ now });
    this.running = new Set();
    this.controllers = new Map();
    this.attached = { downloads: false, webRequest: false, alarms: false };
    this.queuePump = Promise.resolve();
    this.handoffQueue = Promise.resolve();
    this.pendingNativeDownloads = new Map();
    this.lastRecovery = null;
    this.recoveryPromise = null;

    this.onDownloadCreated = (item) => { void this.handleNativeDownloadCreated(item); };
    this.onDownloadChanged = (delta) => { void this.handleNativeDownloadChanged(delta); };
    this.onBeforeRequest = (details) => this.clicks.registerRequest(details);
    this.onBeforeRedirect = (details) => this.clicks.recordRedirect(details);
    this.onRequestError = (details) => this.clicks.removeRequest?.(details?.requestId);
    this.onAlarm = (alarm) => {
      if (alarm?.name === DOWNLOAD_QUEUE_ALARM) void this.recoverAndPump();
    };

    this.attachEvents();
  }

  async getSettings() {
    const stored = await readStorage(this.api.storage.local, DOWNLOAD_SETTINGS_KEY, this.api.runtime);
    return { interceptionEnabled: stored?.interceptionEnabled === true };
  }

  async hasPermission(request) {
    try {
      return await callWebExtensionMethod(this.api.permissions, 'contains', [request], this.api.runtime) === true;
    } catch { return false; }
  }

  async attachEvents() {
    const hasDownloads = await this.hasPermission({ permissions: ['downloads'] });
    if (hasDownloads && !this.attached.downloads && this.api.downloads?.onCreated?.addListener) {
      try {
        this.api.downloads.onCreated.addListener(this.onDownloadCreated);
        this.api.downloads.onChanged?.addListener?.(this.onDownloadChanged);
        this.attached.downloads = true;
      } catch { /* optional permission not granted yet */ }
    } else if (!hasDownloads && this.attached.downloads) {
      try { this.api.downloads.onCreated.removeListener(this.onDownloadCreated); } catch { /* permission revoked */ }
      try { this.api.downloads.onChanged?.removeListener?.(this.onDownloadChanged); } catch { /* permission revoked */ }
      this.attached.downloads = false;
    }
    const settings = await this.getSettings().catch(() => ({ interceptionEnabled: false }));
    if (settings.interceptionEnabled && hasDownloads) this.attachWebRequestEvents();
    if (!this.attached.alarms && this.api.alarms?.onAlarm?.addListener) {
      try {
        this.api.alarms.onAlarm.addListener(this.onAlarm);
        this.attached.alarms = true;
      } catch { /* optional alarms permission */ }
    }
  }

  attachWebRequestEvents() {
    if (this.attached.webRequest || !this.api.webRequest?.onBeforeRequest?.addListener) return false;
    try {
      this.api.webRequest.onBeforeRequest.addListener(this.onBeforeRequest, WEB_REQUEST_FILTER);
      this.api.webRequest.onBeforeRedirect?.addListener?.(this.onBeforeRedirect, WEB_REQUEST_FILTER);
      this.api.webRequest.onErrorOccurred?.addListener?.(this.onRequestError, WEB_REQUEST_FILTER);
      this.attached.webRequest = true;
      return true;
    } catch {
      try { this.api.webRequest.onBeforeRequest.removeListener?.(this.onBeforeRequest); } catch { /* permission unavailable */ }
      try { this.api.webRequest.onBeforeRedirect?.removeListener?.(this.onBeforeRedirect); } catch { /* permission unavailable */ }
      try { this.api.webRequest.onErrorOccurred?.removeListener?.(this.onRequestError); } catch { /* permission unavailable */ }
      return false;
    }
  }

  detachWebRequestEvents() {
    if (!this.attached.webRequest) return;
    try { this.api.webRequest.onBeforeRequest.removeListener(this.onBeforeRequest); } catch { /* permission revoked */ }
    try { this.api.webRequest.onBeforeRedirect?.removeListener?.(this.onBeforeRedirect); } catch { /* permission revoked */ }
    try { this.api.webRequest.onErrorOccurred?.removeListener?.(this.onRequestError); } catch { /* permission revoked */ }
    this.attached.webRequest = false;
  }

  async onPermissionsChanged() {
    await this.attachEvents();
    const settings = await this.getSettings();
    const canObserve = await this.hasPermission({ permissions: ['downloads', 'alarms', 'webRequest'] })
      && await this.hasPermission({ origins: ['http://*/*', 'https://*/*'] })
      && typeof this.api.downloads?.pause === 'function' && typeof this.api.downloads?.resume === 'function'
      && typeof this.api.webRequest?.onBeforeRequest?.addListener === 'function'
      && typeof this.api.webRequest?.onBeforeRedirect?.addListener === 'function'
      && typeof this.api.alarms?.create === 'function';
    if (settings.interceptionEnabled && canObserve) this.attachWebRequestEvents();
    else if (settings.interceptionEnabled && !canObserve) {
      this.detachWebRequestEvents();
      await writeStorage(this.api.storage.local, { [DOWNLOAD_SETTINGS_KEY]: { interceptionEnabled: false } }, this.api.runtime);
      this.clicks.clear();
      this.pendingNativeDownloads.clear();
    }
    await this.ensureAlarm();
    await this.recoverAndPump();
  }

  async ensureRecoveredState() {
    if (!this.recoveryPromise) {
      this.recoveryPromise = this.jobs.markRecovered().then((recovered) => {
        this.lastRecovery = { recovered, timestamp: new Date(this.now()).toISOString() };
        return this.lastRecovery;
      }).catch((error) => {
        this.recoveryPromise = null;
        throw error;
      });
    }
    return this.recoveryPromise;
  }

  async initialize() {
    await this.jobs.open();
    await this.ensureRecoveredState();
    await this.attachEvents();
    await this.ensureAlarm();
    await this.recoverNativeJobs();
    await this.pumpQueue();
    return this.lastRecovery;
  }

  async ensureAlarm() {
    if (typeof this.api.alarms?.create !== 'function') return false;
    try {
      if (!await this.hasPermission({ permissions: ['alarms'] })) return false;
      this.api.alarms.create(DOWNLOAD_QUEUE_ALARM, { periodInMinutes: 1 });
      return true;
    } catch { return false; }
  }

  async recoverAndPump() {
    try {
      await this.jobs.open();
      // The recovery transition is performed once per worker lifecycle. A
      // periodic alarm must never reset a live transfer back to queued.
      await this.ensureRecoveredState();
      await this.recoverNativeJobs();
      await this.pumpQueue();
    } catch (error) {
      console.error('LocalCache download queue recovery failed:', error);
    }
  }

  async recoverNativeJobs() {
    const jobs = await this.jobs.listInternal();
    for (const job of jobs) {
      if (!Number.isSafeInteger(job.nativeDownloadId)
        || !['paused', 'native-fallback', 'needs-refresh', 'failed'].includes(job.state)) continue;
      try {
        const found = await callWebExtensionMethod(this.api.downloads, 'search', [{ id: job.nativeDownloadId }], this.api.runtime);
        const item = Array.isArray(found) ? found[0] : null;
        if (!item) {
          if (job.state === 'paused') await this.jobs.update(job.id, { state: 'queued', nativeState: 'missing' });
          continue;
        }
        if (item.state === 'complete') {
          await this.jobs.update(job.id, { state: 'native-complete', nativeState: item.state, error: '' });
        } else if (item.state === 'interrupted') {
          await this.jobs.update(job.id, { state: 'failed', nativeState: item.state, error: item.error || 'The browser interrupted the native fallback.' });
        } else if (item.state === 'in_progress') {
          // A restart can occur after the native item is created but before the
          // handoff's final queue update. Never start a second managed transfer
          // while that exact browser item remains live.
          await this.jobs.update(job.id, {
            state: 'native-fallback',
            nativeState: item.paused === true ? 'paused' : 'in_progress',
            error: item.paused === true
              ? 'Recovered the paused browser download. Resume it or explicitly choose a fresh managed attempt.'
              : 'Recovered an active browser-native download; LocalCache will not start a competing transfer.'
          });
        }
      } catch { /* The job remains recoverable and can use a fresh URL. */ }
    }
  }

  async getState() {
    const [settings, items, hasDownloads, hasAlarms, hasWebRequest, hasHostAccess] = await Promise.all([
      this.getSettings(), this.jobs.list(),
      this.hasPermission({ permissions: ['downloads'] }),
      this.hasPermission({ permissions: ['alarms'] }),
      this.hasPermission({ permissions: ['webRequest'] }),
      this.hasPermission({ origins: ['http://*/*', 'https://*/*'] })
    ]);
    return {
      items,
      interceptionEnabled: settings.interceptionEnabled,
      interceptionAvailable: typeof this.api.downloads?.pause === 'function'
        && typeof this.api.downloads?.resume === 'function'
        && typeof this.api.webRequest?.onBeforeRequest?.addListener === 'function'
        && typeof this.api.webRequest?.onBeforeRedirect?.addListener === 'function'
        && typeof this.api.alarms?.create === 'function',
      permissions: { downloads: hasDownloads, alarms: hasAlarms, webRequest: hasWebRequest, allSiteAccess: hasHostAccess },
      recovery: this.lastRecovery
    };
  }

  async setInterception(enabled) {
    if (enabled !== true && enabled !== false) throw new Error('The download-interception setting must be boolean.');
    if (enabled) {
      const hasAll = await this.hasPermission({ permissions: ['downloads', 'alarms', 'webRequest'] })
        && await this.hasPermission({ origins: ['http://*/*', 'https://*/*'] });
      if (!hasAll) throw new Error('Grant Downloads, alarms, webRequest and HTTP/HTTPS website access from the explicit Enable interception button first.');
      if (typeof this.api.downloads?.pause !== 'function' || typeof this.api.downloads?.resume !== 'function'
        || typeof this.api.webRequest?.onBeforeRequest?.addListener !== 'function'
        || typeof this.api.webRequest?.onBeforeRedirect?.addListener !== 'function'
        || typeof this.api.alarms?.create !== 'function') {
        throw new Error('This browser does not expose the pause/resume, redirect-observation and recovery APIs needed for safe interception. Native downloads remain unchanged.');
      }
      if (!this.attachWebRequestEvents()) throw new Error('The browser denied the webRequest observer. Interception remains disabled.');
    } else {
      this.detachWebRequestEvents();
      this.clicks.clear();
      this.pendingNativeDownloads.clear();
    }
    await writeStorage(this.api.storage.local, { [DOWNLOAD_SETTINGS_KEY]: { interceptionEnabled: enabled } }, this.api.runtime);
    return this.getState();
  }

  withHandoffLock(operation) {
    const run = this.handoffQueue.then(operation);
    this.handoffQueue = run.catch(() => {});
    return run;
  }

  recordClick(message, sender) {
    return this.withHandoffLock(() => this.recordClickInternal(message, sender));
  }

  async recordClickInternal(message, sender) {
    const settings = await this.getSettings();
    if (!settings.interceptionEnabled || !this.attached.webRequest) return { ok: false, error: 'Click-to-queue interception is disabled.' };
    const tab = sender?.tab;
    const tabId = tab?.id;
    const frameId = sender?.frameId ?? 0;
    if (!Number.isSafeInteger(tabId) || tab.incognito !== false || frameId !== 0
      || typeof sender?.url !== 'string' || typeof tab?.url !== 'string') return { ok: false, error: 'Private, incognito and embedded-frame contexts are excluded.' };
    const clickTimestamp = Number.isFinite(message.timestamp) ? message.timestamp : NaN;
    if (!Number.isFinite(clickTimestamp) || Math.abs(this.now() - clickTimestamp) > 5_000) {
      return { ok: false, error: 'The click message was stale or could not be time-correlated safely.' };
    }
    const prior = await this.jobs.findBySource({ sourceTabId: tabId, sourceFrameId: frameId, sourceElementKey: message.elementKey });
    if (prior && Number.isSafeInteger(prior.nativeDownloadId)) {
      let oldNative;
      try {
        const found = await callWebExtensionMethod(this.api.downloads, 'search', [{ id: prior.nativeDownloadId }], this.api.runtime);
        oldNative = Array.isArray(found) ? found[0] : null;
      } catch {
        return { ok: false, error: 'LocalCache could not verify the previous browser download. The new click will remain browser-native.' };
      }
      if (oldNative?.state === 'in_progress' && oldNative.paused === true) {
        try {
          await callWebExtensionMethod(this.api.downloads, 'cancel', [prior.nativeDownloadId], this.api.runtime);
          const afterCancel = await callWebExtensionMethod(this.api.downloads, 'search', [{ id: prior.nativeDownloadId }], this.api.runtime);
          if (Array.isArray(afterCancel) && afterCancel[0]?.state === 'in_progress') {
            return { ok: false, error: 'The previous paused download could not be retired safely. The new click will remain browser-native.' };
          }
        } catch {
          return { ok: false, error: 'The previous paused download could not be verified or retired. The new click will remain browser-native.' };
        }
      } else if (oldNative && oldNative.state !== 'interrupted') {
        return { ok: false, error: 'A previous native download is still active or complete. LocalCache will not replace it automatically.' };
      }
    }

    const accepted = this.clicks.record({
      tabId, frameId, url: message.url, elementKey: message.elementKey,
      incognito: tab.incognito, sourceUrl: sender.url, timestamp: clickTimestamp
    });
    if (!accepted) return { ok: false, error: 'The click was ambiguous, sensitive, repeated or outside the permitted context.' };

    if (prior) {
      await this.jobs.replaceUrl(prior.id, message.url, { clearSegments: true, state: 'waiting-native' });
      await this.jobs.update(prior.id, { nativeDownloadId: null, nativeState: 'waiting-for-new-browser-download' });
    }
    // The browser can emit downloads.onCreated before the content-script message
    // reaches the service worker. Retry only short-lived items whose exact
    // original URL already has one unique request-ledger candidate.
    void this.retryPendingNativeDownloads();
    return { ok: true };
  }

  handleNativeDownloadCreated(item) {
    return this.withHandoffLock(() => this.handleNativeDownloadCreatedInternal(item));
  }

  rememberPendingNativeDownload(item) {
    const timestamp = this.now();
    for (const [id, entry] of this.pendingNativeDownloads) {
      if (timestamp - entry.timestamp > PENDING_NATIVE_DOWNLOAD_TTL_MS) this.pendingNativeDownloads.delete(id);
    }
    if (!Number.isSafeInteger(item?.id) || typeof item?.url !== 'string') return false;
    if (this.pendingNativeDownloads.size >= MAX_PENDING_NATIVE_DOWNLOADS) {
      const oldest = [...this.pendingNativeDownloads.entries()].sort((a, b) => a[1].timestamp - b[1].timestamp)[0];
      if (oldest) this.pendingNativeDownloads.delete(oldest[0]);
    }
    this.pendingNativeDownloads.set(item.id, { item, timestamp });
    return true;
  }

  async retryPendingNativeDownloads() {
    const timestamp = this.now();
    for (const [id, entry] of this.pendingNativeDownloads) {
      this.pendingNativeDownloads.delete(id);
      if (timestamp - entry.timestamp > PENDING_NATIVE_DOWNLOAD_TTL_MS) continue;
      await this.handleNativeDownloadCreated(entry.item);
    }
  }

  async handleNativeDownloadCreatedInternal(item) {
    const settings = await this.getSettings().catch(() => ({ interceptionEnabled: false }));
    if (!settings.interceptionEnabled || item?.byExtensionId === this.api.runtime.id) return;
    const matched = this.clicks.matchDownload(item);
    if (!matched) {
      if (this.clicks.hasPendingRequestCandidate?.(item)) this.rememberPendingNativeDownload(item);
      return;
    }
    this.pendingNativeDownloads.delete(item.id);

    let job = null;
    try {
      job = await this.jobs.findBySource({
        sourceTabId: matched.sourceTabId,
        sourceFrameId: matched.sourceFrameId,
        sourceElementKey: matched.sourceElementKey
      });
      if (!job) {
        const created = await this.jobs.create({
          url: matched.finalUrl,
          source: 'click', initialState: 'waiting-native',
          sourceTabId: matched.sourceTabId,
          sourceFrameId: matched.sourceFrameId, sourceElementKey: matched.sourceElementKey,
          nativeDownloadId: item.id, filename: item.filename,
          redirectCount: Math.max(0, matched.redirectChain.length - 1),
          redirectHosts: matched.redirectChain.map((entry) => { try { return new URL(entry).hostname; } catch { return ''; } }).filter(Boolean)
        });
        if (created.duplicate) return;
        job = await this.jobs.get(created.job.id);
      } else {
        await this.jobs.replaceUrl(job.id, matched.finalUrl, { clearSegments: true, state: 'waiting-native' });
        await this.jobs.update(job.id, { nativeDownloadId: item.id, nativeState: 'waiting-for-native-pause' });
        job = await this.jobs.get(job.id);
      }

      // Persist a waiting-native record before pausing the browser. If the worker
      // dies at this point, startup recovery marks the handoff interrupted and
      // leaves the browser's own transfer intact.
      if (typeof this.api.downloads?.pause !== 'function' || typeof this.api.downloads?.resume !== 'function') {
        await this.jobs.update(job.id, { state: 'native-fallback', nativeState: item.state, error: 'This browser cannot pause and safely hand off a native download. The browser transfer was left unchanged.' });
        return;
      }
      let paused = false;
      try {
        await callWebExtensionMethod(this.api.downloads, 'pause', [item.id], this.api.runtime);
        const found = await callWebExtensionMethod(this.api.downloads, 'search', [{ id: item.id }], this.api.runtime);
        paused = Array.isArray(found) && found[0]?.state === 'in_progress' && found[0]?.paused === true;
      } catch { paused = false; }
      if (!paused) {
        // A failed pause may have succeeded just before the API error. Check and
        // resume only when the browser confirms that exact item is paused.
        try {
          const found = await callWebExtensionMethod(this.api.downloads, 'search', [{ id: item.id }], this.api.runtime);
          if (Array.isArray(found) && found[0]?.state === 'in_progress' && found[0]?.paused === true) {
            await callWebExtensionMethod(this.api.downloads, 'resume', [item.id], this.api.runtime);
          }
        } catch { /* Leave the browser-native item alone when its state is unknown. */ }
        await this.jobs.update(job.id, { state: 'native-fallback', nativeState: 'in_progress', error: 'The browser did not confirm a pause. Its native download remains in control.' });
        return;
      }
      await this.jobs.update(job.id, {
        state: 'queued', nativeDownloadId: item.id, nativeState: 'paused',
        filename: item.filename || job.filename,
        redirectCount: Math.max(0, matched.redirectChain.length - 1)
      });
      void this.pumpQueue();
    } catch (error) {
      if (job?.id) {
        try { await this.jobs.update(job.id, { state: 'native-fallback', nativeState: 'in_progress', error: 'LocalCache could not complete the handoff. The browser-native transfer remains the fallback.' }); } catch { /* no durable job to update */ }
      }
      console.warn('LocalCache could not adopt the exact-click download; the native transfer remains in control.', error);
    }
  }

  async handleNativeDownloadChanged(delta) {
    if (!Number.isSafeInteger(delta?.id)) return;
    const jobs = await this.jobs.listInternal().catch(() => []);
    const job = jobs.find((entry) => entry.nativeDownloadId === delta.id);
    if (!job) return;
    const state = delta.state?.current;
    const paused = delta.paused?.current;
    if (state === 'complete') {
      await this.jobs.update(job.id, { state: job.state === 'ready-to-save' ? job.state : 'native-complete', nativeState: 'complete' });
    } else if (state === 'interrupted') {
      await this.jobs.update(job.id, { state: 'failed', nativeState: 'interrupted', error: String(delta.error?.current ?? 'Native download interrupted').slice(0, 240) });
    } else if (paused === false && job.source === 'click' && ['queued', 'preparing', 'downloading', 'paused'].includes(job.state)) {
      const controller = this.controllers.get(job.id);
      controller?.abort();
      await this.jobs.update(job.id, { state: 'native-fallback', nativeState: 'in_progress', error: 'The browser-native transfer resumed outside LocalCache.' });
    }
  }

  async addManual({ url, allowDuplicate = false, filename = '' }) {
    if (!await this.hasPermission({ permissions: ['downloads', 'alarms'] })) throw new Error('Enable the optional Downloads and alarms permissions before adding recoverable queue jobs.');
    const result = await this.jobs.create({ url, source: 'manual', allowDuplicate, filename });
    if (result.duplicate) return { ok: false, duplicate: true, existing: result.duplicate };
    await this.ensureAlarm();
    void this.pumpQueue();
    return { ok: true, job: result.job };
  }

  async refreshUrl({ id, url }) {
    const job = await this.jobs.get(id);
    if (!job) throw new Error('The download job no longer exists.');
    if (!['needs-refresh', 'failed'].includes(job.state)) throw new Error('Only a failed or expired queue job can accept a replacement URL.');
    if (Number.isSafeInteger(job.nativeDownloadId)) {
      let item;
      try {
        const found = await callWebExtensionMethod(this.api.downloads, 'search', [{ id: job.nativeDownloadId }], this.api.runtime);
        item = Array.isArray(found) ? found[0] : null;
      } catch {
        throw new Error('LocalCache could not verify the previous native download. The queue URL was not changed.');
      }
      if (item?.state === 'in_progress' && item.paused === true) {
        try {
          await callWebExtensionMethod(this.api.downloads, 'cancel', [job.nativeDownloadId], this.api.runtime);
          const afterCancel = await callWebExtensionMethod(this.api.downloads, 'search', [{ id: job.nativeDownloadId }], this.api.runtime);
          if (Array.isArray(afterCancel) && afterCancel[0]?.state === 'in_progress') {
            throw new Error('The previous native download is still active. The replacement URL was not started.');
          }
        } catch (error) {
          throw new Error(`LocalCache could not safely retire the previous native download: ${safeError(error)}`);
        }
      } else if (item?.state === 'in_progress') {
        throw new Error('The previous native download is active and was not paused. The replacement URL was not started.');
      } else if (item && !['interrupted', 'complete'].includes(item.state)) {
        throw new Error('The previous native download has an unknown state. The replacement URL was not started.');
      }
    }
    await this.jobs.replaceUrl(id, url, { clearSegments: true });
    await this.jobs.update(id, { nativeDownloadId: null, nativeState: 'replaced-by-user-supplied-url' });
    const updated = (await this.jobs.list()).find((item) => item.id === id) ?? null;
    void this.pumpQueue();
    return { ok: true, job: updated };
  }

  async pause(id) {
    const job = await this.jobs.get(id);
    if (!job) throw new Error('The download job no longer exists.');
    if (job.state === 'native-fallback' && Number.isSafeInteger(job.nativeDownloadId)) {
      await callWebExtensionMethod(this.api.downloads, 'pause', [job.nativeDownloadId], this.api.runtime);
      const found = await callWebExtensionMethod(this.api.downloads, 'search', [{ id: job.nativeDownloadId }], this.api.runtime);
      if (!Array.isArray(found) || found[0]?.paused !== true) throw new Error('The browser did not confirm that the native download paused.');
      await this.jobs.update(id, { state: 'native-fallback', nativeState: 'paused', error: 'Native browser download paused by the user.' });
      return { ok: true, native: true };
    }
    this.controllers.get(id)?.abort();
    await this.jobs.update(id, { state: 'paused', error: 'Paused by the user.' });
    return { ok: true };
  }

  async resume(id) {
    const job = await this.jobs.get(id);
    if (!job) throw new Error('The download job no longer exists.');
    if (job.state === 'needs-refresh') throw new Error('This URL has expired or changed. Refresh it from the original link or paste a fresh URL first.');
    if (job.state === 'native-fallback' && Number.isSafeInteger(job.nativeDownloadId)) {
      const found = await callWebExtensionMethod(this.api.downloads, 'search', [{ id: job.nativeDownloadId }], this.api.runtime);
      const item = Array.isArray(found) ? found[0] : null;
      if (item?.state === 'in_progress' && item.paused === true) {
        await callWebExtensionMethod(this.api.downloads, 'resume', [job.nativeDownloadId], this.api.runtime);
        return { ok: true, native: true };
      }
      if (item?.state === 'in_progress') return { ok: true, native: true };
      if (item?.state === 'complete') {
        await this.jobs.update(id, { state: 'native-complete', nativeState: 'complete', error: '' });
        return { ok: true, native: true };
      }
      const url = await this.jobs.decryptUrl(job);
      await this.startNativeFallback(job, url, 'The previous browser-native item was interrupted; a new Save As download was started.');
      return { ok: true, native: true, restarted: true };
    }
    await this.jobs.update(id, { state: 'queued', error: '' });
    void this.pumpQueue();
    return { ok: true };
  }

  async useNativeFallback(id) {
    const job = await this.jobs.get(id);
    if (!job) throw new Error('The download job no longer exists.');
    this.controllers.get(id)?.abort();
    const url = await this.jobs.decryptUrl(job);
    await this.startNativeFallback(job, url, 'The user selected the browser-native download engine.');
    return { ok: true };
  }

  async cancel(id) {
    const job = await this.jobs.get(id);
    if (!job || ['saved', 'native-complete', 'cancelled'].includes(job.state)) return { ok: true };
    // Commit the terminal state before aborting network/native work. The store
    // refuses any later worker transition out of a terminal state.
    await this.jobs.update(id, { state: 'cancelled', receivedBytes: 0, completedSegments: [], error: 'Cancelled by the user.' });
    this.controllers.get(id)?.abort();
    if (Number.isSafeInteger(job.nativeDownloadId) && ['click', 'manual'].includes(job.source)) {
      try { await callWebExtensionMethod(this.api.downloads, 'cancel', [job.nativeDownloadId], this.api.runtime); } catch { /* already finished */ }
    }
    await this.jobs.clearSegments(id);
    return { ok: true };
  }

  async markSaved(id, sha256) {
    const job = await this.jobs.get(id);
    if (!job || job.state !== 'ready-to-save' || typeof sha256 !== 'string' || sha256 !== job.sha256) {
      throw new Error('The saved file did not match the verified queue result.');
    }
    if (Number.isSafeInteger(job.nativeDownloadId)) {
      try { await callWebExtensionMethod(this.api.downloads, 'cancel', [job.nativeDownloadId], this.api.runtime); } catch { /* may already be cancelled */ }
      try { await callWebExtensionMethod(this.api.downloads, 'erase', [{ id: job.nativeDownloadId }], this.api.runtime); } catch { /* history cleanup is optional */ }
    }
    await this.jobs.update(id, { state: 'saved', nativeDownloadId: null, nativeState: 'superseded-by-verified-localcache-file', completedSegments: [] });
    await this.jobs.clearSegments(id);
    return { ok: true };
  }

  async pumpQueue() {
    const operation = this.queuePump.then(async () => {
      const jobs = await this.jobs.listInternal();
      const available = Math.max(0, DOWNLOAD_JOB_CONCURRENCY - this.running.size);
      const queued = jobs.filter((job) => job.state === 'queued').slice(0, available);
      for (const job of queued) void this.runJob(job.id);
    });
    this.queuePump = operation.catch(() => {});
    return operation;
  }

  async runJob(id) {
    if (this.running.has(id)) return;
    this.running.add(id);
    const controller = new AbortController();
    this.controllers.set(id, controller);
    try {
      let job = await this.jobs.get(id);
      if (!job || !['queued', 'preparing', 'downloading'].includes(job.state)) return;
      const url = await this.jobs.decryptUrl(job);
      const permissionOrigin = originPermission(url);
      const hasHostPermission = permissionOrigin ? await this.hasPermission({ origins: [permissionOrigin] }) : false;
      if (!hasHostPermission) {
        await this.startNativeFallback(job, url, 'This origin is not permitted for range fetching; using the browser-native engine.');
        return;
      }

      await this.jobs.update(id, { state: 'preparing', error: '' });
      let probe;
      try {
        probe = await probeRangeSupport(url, {
          fetchImpl: this.fetchImpl, signal: controller.signal,
          credentials: job.credentials || 'include',
          previousValidator: job.validator ?? null
        });
      } catch (error) {
        const classified = classifyTransferFailure(error);
        if (classified === 'needs-refresh') {
          await this.jobs.clearSegments(id);
          await this.jobs.update(id, { state: 'needs-refresh', error: safeError(error), completedSegments: [], receivedBytes: 0 });
        } else if (error?.code === 'RANGE_UNSUPPORTED' || error?.code === 'NO_STABLE_VALIDATOR'
          || error?.code === 'RESOURCE_TOO_LARGE' || error?.code === 'ENCODED_RANGE'
          || error?.code === 'RANGE_MISMATCH' || error?.code === 'UNSAFE_REDIRECT' || !job.validator) {
          await this.startNativeFallback(job, url, safeError(error));
        } else {
          await this.jobs.update(id, { state: controller.signal.aborted ? 'paused' : 'failed', error: safeError(error) });
        }
        return;
      }

      if (!await hasStorageBudget(probe.totalBytes)) {
        await this.startNativeFallback(job, url, 'LocalCache could not reserve enough local storage for a verified segmented copy.');
        return;
      }

      if (job.validator && (job.totalBytes !== probe.totalBytes || probe.url !== url)) {
        await this.jobs.clearSegments(id);
        await this.jobs.update(id, { state: 'needs-refresh', completedSegments: [], receivedBytes: 0, error: 'The refreshed endpoint no longer matches the saved resource.' });
        return;
      }
      if (!job.validator) {
        const encryptedFinal = await this.jobs.encryptUrl(id, probe.url);
        await this.jobs.update(id, {
          urlCipher: encryptedFinal,
          totalBytes: probe.totalBytes,
          receivedBytes: 0,
          segmentCount: probe.segments.length,
          validator: probe.validator,
          expectedSha256: probe.expectedSha256,
          filename: probe.filename || job.filename,
          contentType: probe.contentType,
          error: ''
        });
      }

      job = await this.jobs.get(id);
      const ranges = createDownloadSegmentRanges(probe.totalBytes);
      if (!ranges.length) {
        await this.startNativeFallback(job, url, 'This file is outside LocalCache managed-transfer limits.');
        return;
      }
      const completed = new Set(job.completedSegments ?? []);
      const pending = ranges.filter((range) => !completed.has(range.index));
      await this.jobs.update(id, { state: 'downloading' });
      let next = 0;
      let firstFailure = null;
      const worker = async () => {
        while (!controller.signal.aborted && !firstFailure) {
          const index = next;
          next += 1;
          if (index >= pending.length) return;
          const segment = pending[index];
          try {
            const bytes = await fetchValidatedSegment(probe.url, segment, probe.validator, {
              fetchImpl: this.fetchImpl, signal: controller.signal,
              credentials: job.credentials || 'include',
              expectedFinalUrl: probe.url, totalBytes: probe.totalBytes
            });
            await this.jobs.putSegment(id, segment.index, segment.start, segment.end, bytes);
          } catch (error) {
            firstFailure = error;
            controller.abort();
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(DOWNLOAD_SEGMENT_CONCURRENCY, pending.length) }, worker));
      if (firstFailure) {
        const latestJob = await this.jobs.get(id);
        if (!latestJob || ['cancelled', 'saved', 'native-complete', 'native-fallback', 'ready-to-save'].includes(latestJob.state)) return;
        const state = classifyTransferFailure(firstFailure);
        if (state === 'needs-refresh') {
          await this.jobs.clearSegments(id);
          await this.jobs.update(id, { state: 'needs-refresh', receivedBytes: 0, completedSegments: [], error: safeError(firstFailure) });
        } else if (controller.signal.aborted && firstFailure?.name === 'AbortError') {
          await this.jobs.update(id, { state: 'paused', error: 'Paused by the user.' });
        } else {
          await this.startNativeFallback(job, url, safeError(firstFailure));
        }
        return;
      }
      if (controller.signal.aborted) {
        await this.jobs.update(id, { state: 'paused', error: 'Paused by the user.' });
        return;
      }

      await this.jobs.update(id, { state: 'verifying' });
      const hasher = new IncrementalSha256();
      let expectedStart = 0;
      let received = 0;
      for (let index = 0; index < ranges.length; index += 1) {
        if (controller.signal.aborted) {
          await this.jobs.update(id, { state: 'paused', error: 'Paused by the user.' });
          return;
        }
        const part = await this.jobs.getSegment(id, index);
        const expected = ranges[index];
        if (!part || part.index !== index || part.start !== expected.start || part.end !== expected.end
          || part.bytes.byteLength !== expected.length || part.start !== expectedStart) {
          throw new Error(`Segment ${index + 1} is missing, out of order or has an invalid length.`);
        }
        hasher.update(part.bytes);
        received += part.bytes.byteLength;
        expectedStart = part.end + 1;
      }
      const sha256 = hasher.digest();
      if (received !== probe.totalBytes || expectedStart !== probe.totalBytes) throw new Error('Final file length did not match the server-advertised total.');
      if (probe.expectedSha256 && probe.expectedSha256.toLowerCase() !== sha256) {
        await this.jobs.update(id, { state: 'failed', error: 'The final SHA-256 did not match the server-advertised digest. The file was not made available to save.', sha256 });
        return;
      }
      await this.jobs.update(id, {
        state: 'ready-to-save', receivedBytes: received, sha256,
        serverDigestVerified: Boolean(probe.expectedSha256),
        error: ''
      });
    } catch (error) {
      const job = await this.jobs.get(id).catch(() => null);
      if (job && ['cancelled', 'saved', 'native-complete', 'native-fallback', 'ready-to-save'].includes(job.state)) return;
      const state = controller.signal.aborted ? 'paused' : 'failed';
      if (job) await this.jobs.update(id, { state, error: safeError(error) }).catch(() => {});
    } finally {
      this.running.delete(id);
      this.controllers.delete(id);
      void this.pumpQueue();
    }
  }

  async startNativeFallback(job, url, reason) {
    try {
      const current = await this.jobs.get(job.id);
      if (!current || ['cancelled', 'saved', 'native-complete'].includes(current.state)) return;
      await this.jobs.clearSegments(job.id);
      await this.jobs.update(job.id, { completedSegments: [], receivedBytes: 0, segmentCount: 0 });
      if (Number.isSafeInteger(job.nativeDownloadId)) {
        const found = await callWebExtensionMethod(this.api.downloads, 'search', [{ id: job.nativeDownloadId }], this.api.runtime);
        const nativeItem = Array.isArray(found) ? found[0] : null;
        if (nativeItem?.state === 'in_progress' && nativeItem.paused === true) {
          await callWebExtensionMethod(this.api.downloads, 'resume', [job.nativeDownloadId], this.api.runtime);
          await this.jobs.update(job.id, { state: 'native-fallback', nativeState: 'in_progress', error: `Native browser fallback: ${reason}` });
          return;
        }
        if (nativeItem?.state === 'in_progress' && nativeItem.paused !== true) {
          await this.jobs.update(job.id, { state: 'native-fallback', nativeState: 'in_progress', error: `Native browser fallback already active: ${reason}` });
          return;
        }
        if (nativeItem?.state === 'complete') {
          await this.jobs.update(job.id, { state: 'native-complete', nativeState: 'complete', error: 'The browser-native download already completed.' });
          return;
        }
        if (nativeItem && nativeItem.state !== 'interrupted') {
          throw new Error('The existing native download has an unknown state. A second native transfer was not started.');
        }
      }
      const id = await callWebExtensionMethod(this.api.downloads, 'download', [{ url, saveAs: true, conflictAction: 'uniquify' }], this.api.runtime);
      const latest = await this.jobs.get(job.id);
      if (!latest || ['cancelled', 'saved', 'native-complete'].includes(latest.state)) {
        try { await callWebExtensionMethod(this.api.downloads, 'cancel', [id], this.api.runtime); } catch { /* the browser may already have completed it */ }
        return;
      }
      await this.jobs.update(job.id, { state: 'native-fallback', nativeDownloadId: id, nativeState: 'in_progress', error: `Native browser fallback: ${reason}` });
    } catch (error) {
      await this.jobs.update(job.id, { state: 'failed', error: `Native fallback could not start: ${safeError(error)}` });
    }
  }

  async handleMessage(message, sender) {
    switch (message.type) {
      case 'download:queue-get': return { ok: true, state: await this.getState() };
      case 'download:observer-status': {
        const settings = await this.getSettings();
        const [permissions, hostAccess] = await Promise.all([
          this.hasPermission({ permissions: ['downloads', 'alarms', 'webRequest'] }),
          this.hasPermission({ origins: ['http://*/*', 'https://*/*'] })
        ]);
        const supported = typeof this.api.downloads?.pause === 'function' && typeof this.api.downloads?.resume === 'function'
          && typeof this.api.webRequest?.onBeforeRequest?.addListener === 'function'
          && typeof this.api.webRequest?.onBeforeRedirect?.addListener === 'function'
          && typeof this.api.alarms?.create === 'function';
        return { ok: true, enabled: settings.interceptionEnabled && permissions && hostAccess && supported };
      }
      case 'download:queue-add': return this.addManual(message);
      case 'download:queue-refresh-url': return this.refreshUrl(message);
      case 'download:queue-pause': return this.pause(message.id);
      case 'download:queue-resume': return this.resume(message.id);
      case 'download:queue-native-fallback': return this.useNativeFallback(message.id);
      case 'download:queue-cancel': return this.cancel(message.id);
      case 'download:queue-saved': return this.markSaved(message.id, message.sha256);
      case 'download:interception-set': return { ok: true, state: await this.setInterception(message.enabled) };
      case 'download:record-click': return this.recordClick(message, sender);
      default: return null;
    }
  }
}
