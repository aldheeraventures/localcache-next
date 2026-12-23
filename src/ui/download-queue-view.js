import { InstallIdentityStore } from '../core/install-identity.js';
import { IncrementalSha256 } from '../protection/download-digest.js';
import { DownloadJobStore } from '../protection/download-job-store.js';
import {
  DOWNLOAD_MAX_BLOB_SAVE_BYTES,
  createDownloadSegmentRanges
} from '../protection/download-queue.js';
import { callWebExtensionMethod, validateDownloadUrl } from '../protection/download-manager.js';
import { COMMANDS } from '../shared/constants.js';

const REFRESH_INTERVAL_MS = 1_500;

function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return 'Unknown size';
  if (value < 1_000) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let amount = value / 1_000;
  let index = 0;
  while (amount >= 1_000 && index < units.length - 1) { amount /= 1_000; index += 1; }
  return `${amount.toFixed(amount >= 100 ? 0 : 1)} ${units[index]}`;
}

function safeOriginPattern(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return `${url.protocol}//${url.hostname}/*`;
  } catch { return null; }
}

function stateText(state) {
  return String(state || 'unknown').replaceAll('-', ' ').replaceAll('_', ' ').toUpperCase();
}

export function initializeDownloadQueueView(root, api) {
  if (!root) throw new Error('The LocalCache queue view root is missing.');
  const state = { jobs: [], interceptionEnabled: false, interceptionAvailable: false, permissions: {}, timer: null, disposed: false, busy: false };
  const container = document.createElement('section');
  container.className = 'managed-download-queue';
  container.innerHTML = `
    <div class="downloads-toolbar">
      <div><span class="eyebrow">LOCALCACHE DOWNLOAD ENGINE</span><h3>Download queue</h3><p class="muted">Manual queue by default. URL capture is opt-in and tied to one exact top-frame click.</p></div>
      <div class="downloads-toolbar-actions"><button class="button button-secondary" type="button" data-queue-action="refresh">Refresh queue</button></div>
    </div>
    <div class="notice-panel" data-queue-role="permissions">
      <div class="notice-icon">i</div><div><strong>Enable the native download bridge</strong><p class="muted">LocalCache needs the optional browser Downloads API to create a safe native fallback. This feature does not request broad website access for manual queue items.</p></div>
    </div>
    <div class="downloads-url-row">
      <label for="localcache-queue-url"><strong>Add a download to LocalCache</strong><small>HTTP/HTTPS GET only. URL query tokens are preserved but encrypted in LocalCache storage.</small></label>
      <div class="downloads-url-controls"><input id="localcache-queue-url" type="url" inputmode="url" placeholder="https://example.com/file.zip" autocomplete="url"><button class="button button-primary" type="button" data-queue-action="add">Add to queue</button></div>
      <label class="queue-checkbox"><input type="checkbox" data-queue-role="allow-duplicate"> Allow a separate job for this exact URL even when one already exists</label>
    </div>
    <div class="queue-interception-panel">
      <div><strong>Optional exact-click interception</strong><p class="muted">When enabled, LocalCache observes eligible download links. It never prevents the browser click. It adopts a transfer only after exact click, request and redirect correlation, and a confirmed native pause. Private/incognito, embedded frames and sensitive workflows are excluded.</p></div>
      <button class="button button-secondary" type="button" data-queue-action="toggle-interception">Enable interception</button>
    </div>
    <p class="downloads-feedback muted small" data-queue-role="feedback" role="status" aria-live="polite">Loading encrypted LocalCache queue…</p>
    <div class="downloads-list" data-queue-role="list"><div class="empty-state compact"><span>↓</span><h3>Loading queue</h3><p>Restoring LocalCache jobs.</p></div></div>
    <p class="downloads-privacy muted tiny">LocalCache keeps full download URLs and partial segments encrypted at rest. It does not replay forms or POST requests. Segmented transfers require exact 206 range responses, a strong ETag, stable final URL and final SHA-256 verification; otherwise the browser-native download is used.</p>
  `;
  root.prepend(container);

  const role = (name) => container.querySelector(`[data-queue-role="${name}"]`);
  const button = (name) => container.querySelector(`[data-queue-action="${name}"]`);
  const feedback = (message) => { role('feedback').textContent = message; };

  const storageArea = {
    get: (...args) => callWebExtensionMethod(api.storage.local, 'get', args, api.runtime),
    set: (...args) => callWebExtensionMethod(api.storage.local, 'set', args, api.runtime),
    remove: (...args) => callWebExtensionMethod(api.storage.local, 'remove', args, api.runtime)
  };
  const identity = new InstallIdentityStore({ storageArea });
  let store = null;
  let storeError = '';
  try {
    store = new DownloadJobStore({ getInstallCode: () => identity.getOrCreate() });
  } catch (error) {
    storeError = error?.message || 'Encrypted LocalCache storage is unavailable.';
  }

  async function send(message) {
    const result = await callWebExtensionMethod(api.runtime, 'sendMessage', [message], api.runtime);
    if (!result?.ok) throw new Error(result?.error || 'The background download manager rejected the request.');
    return result;
  }

  async function refresh({ quiet = false } = {}) {
    if (state.disposed || state.busy) return;
    state.busy = true;
    try {
      const response = await send({ type: COMMANDS.DOWNLOAD_QUEUE_GET });
      state.jobs = response.state?.items ?? [];
      state.interceptionEnabled = response.state?.interceptionEnabled === true;
      state.interceptionAvailable = response.state?.interceptionAvailable === true;
      state.permissions = response.state?.permissions ?? {};
      render();
      if (!quiet) feedback(`LocalCache queue restored: ${state.jobs.length} of 100 job slots are in use. URLs and partial data are encrypted locally.`);
    } catch (error) {
      if (!quiet) feedback(`Could not load the LocalCache queue: ${error.message}`);
    } finally {
      state.busy = false;
      updatePolling();
    }
  }

  function appendAction(actions, job, action, label, visible = true) {
    if (!visible) return;
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'button button-secondary download-action';
    element.textContent = label;
    element.dataset.queueAction = action;
    element.dataset.jobId = job.id;
    actions.append(element);
  }

  function render() {
    const list = role('list');
    list.replaceChildren();
    role('permissions').hidden = state.permissions.downloads === true;
    const intercept = button('toggle-interception');
    intercept.disabled = !state.interceptionAvailable;
    intercept.textContent = state.interceptionEnabled ? 'Turn off interception' : 'Enable interception';
    intercept.setAttribute('aria-pressed', String(state.interceptionEnabled));
    if (!state.interceptionAvailable) {
      role('feedback').textContent = storeError || 'This browser does not expose the complete observer and native-pause API required for safe exact-click interception. Manual queue and native fallback remain available where its Downloads API is supported.';
    }
    if (typeof api.downloads?.download !== 'function' || typeof api.downloads?.search !== 'function') {
      button('add').disabled = true;
      role('permissions').querySelector('strong').textContent = 'Native download bridge unavailable';
      role('permissions').querySelector('p').textContent = 'This target leaves transfers to the browser’s built-in download UI. LocalCache will not attempt an unverified substitute.';
    }
    if (!state.jobs.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state compact';
      const icon = document.createElement('span'); icon.textContent = '↓';
      const heading = document.createElement('h3'); heading.textContent = 'Your LocalCache queue is empty';
      const paragraph = document.createElement('p'); paragraph.textContent = 'Add a URL above, or enable exact-click interception to adopt eligible link downloads.';
      empty.append(icon, heading, paragraph); list.append(empty); return;
    }

    for (const job of state.jobs) {
      const card = document.createElement('article'); card.className = 'download-item';
      const main = document.createElement('div'); main.className = 'download-item-main';
      const titleRow = document.createElement('div'); titleRow.className = 'download-title-row';
      const title = document.createElement('strong'); title.className = 'download-filename'; title.textContent = job.filename || 'Download';
      const pill = document.createElement('span'); pill.className = `download-status download-status-${job.state}`; pill.textContent = stateText(job.state);
      titleRow.append(title, pill);
      const total = job.totalBytes >= 0 ? formatBytes(job.totalBytes) : 'Size pending';
      const meta = document.createElement('p'); meta.className = 'download-meta';
      meta.textContent = `${job.sourceHost || 'Unknown source'} · ${formatBytes(job.receivedBytes)} / ${total} · ${job.source === 'click' ? 'Exact clicked link' : 'Manual queue'} · ${job.redirectCount || 0} redirects`;
      main.append(titleRow, meta);
      if (Number.isFinite(job.progress)) {
        const progress = document.createElement('div'); progress.className = 'download-progress';
        const bar = document.createElement('span'); bar.style.width = `${Math.max(0, Math.min(100, job.progress)).toFixed(1)}%`; progress.append(bar);
        const label = document.createElement('small'); label.textContent = `${job.progress.toFixed(1)}% · ${job.completedSegments}/${job.segmentCount} segments verified in storage`;
        main.append(progress, label);
      }
      if (job.serverDigestVerified) {
        const digest = document.createElement('small'); digest.className = 'downloads-privacy'; digest.textContent = 'Server representation digest and LocalCache SHA-256 agree.'; main.append(digest);
      }
      if (job.error) { const error = document.createElement('p'); error.className = 'download-error'; error.textContent = job.error; main.append(error); }
      const actions = document.createElement('div'); actions.className = 'download-actions';
      appendAction(actions, job, 'pause', 'Pause', ['queued', 'preparing', 'downloading', 'native-fallback'].includes(job.state));
      appendAction(actions, job, 'resume', 'Resume', job.canResume);
      appendAction(actions, job, 'save', 'Verify and save', job.canSave);
      appendAction(actions, job, 'refresh-url', 'Paste fresh URL', job.canRefresh || job.canRefresh === false && job.state === 'needs-refresh');
      appendAction(actions, job, 'native', 'Use browser download', job.canUseNative);
      appendAction(actions, job, 'cancel', 'Cancel', job.canCancel);
      card.append(main, actions); list.append(card);
    }
  }

  async function requestPermissions(request) {
    return callWebExtensionMethod(api.permissions, 'request', [request], api.runtime);
  }

  async function addManual() {
    if (storeError) throw new Error(storeError);
    if (typeof api.downloads?.download !== 'function' || typeof api.downloads?.search !== 'function') {
      throw new Error('This browser target does not expose a verified native Downloads API. Use its built-in download controls.');
    }
    const input = container.querySelector('#localcache-queue-url');
    const url = validateDownloadUrl(input.value);
    if (!url) { input.focus(); throw new Error('Enter a valid HTTP or HTTPS GET URL without embedded credentials.'); }
    const origin = safeOriginPattern(url);
    const granted = await requestPermissions({ permissions: ['downloads', 'alarms'], origins: origin ? [origin] : [] });
    if (granted !== true) throw new Error('Grant the optional Downloads permission to add managed queue jobs.');
    const allowDuplicate = role('allow-duplicate').checked;
    const response = await send({ type: COMMANDS.DOWNLOAD_QUEUE_ADD, url, allowDuplicate });
    input.value = '';
    if (response.duplicate) feedback(`This exact URL already has a queue job: ${response.existing.filename} (${stateText(response.existing.state)}). Enable “Allow a separate job” to add another copy.`);
    else feedback('Added to the persistent LocalCache queue. Range capability is being checked; the browser-native engine is used automatically if strict verification is unavailable.');
    await refresh({ quiet: true });
  }

  async function toggleInterception() {
    const enabled = !state.interceptionEnabled;
    if (enabled) {
      const granted = await requestPermissions({
        permissions: ['downloads', 'alarms', 'webRequest'],
        origins: ['http://*/*', 'https://*/*']
      });
      if (granted !== true) throw new Error('The requested Downloads, alarms, webRequest and HTTP/HTTPS website permissions were not granted. Interception remains off.');
    }
    await send({ type: COMMANDS.DOWNLOAD_INTERCEPTION_SET, enabled });
    await refresh({ quiet: true });
    feedback(enabled
      ? 'Exact-click observation enabled. LocalCache still leaves the browser click untouched and adopts only unambiguous, confirmed-paused downloads.'
      : 'Exact-click observation is off. New downloads use the browser-native path unless added manually to the queue.');
  }

  async function saveJob(job) {
    // Start the picker synchronously from the user's click before any await.
    let pickerPromise = null;
    if (typeof window.showSaveFilePicker === 'function') {
      pickerPromise = window.showSaveFilePicker({ suggestedName: job.filename || 'download' });
    }
    if (!store) throw new Error(storeError || 'Encrypted queue storage is unavailable in this browser.');
    const stored = await store.get(job.id);
    if (!stored || stored.state !== 'ready-to-save' || !Number.isSafeInteger(stored.totalBytes) || stored.totalBytes < 1) {
      throw new Error('The queue item is no longer ready to save. Refresh the queue and try again.');
    }
    const ranges = createDownloadSegmentRanges(stored.totalBytes);
    const hasher = new IncrementalSha256();
    let writable = null;
    let filePicker = null;
    const blobParts = pickerPromise ? null : [];
    if (pickerPromise) {
      filePicker = await pickerPromise;
      writable = await filePicker.createWritable({ keepExistingData: false });
    } else if (stored.totalBytes > DOWNLOAD_MAX_BLOB_SAVE_BYTES) {
      throw new Error('This browser has no verified streaming file picker and this file is too large for a safe in-memory save. Use the browser-native download fallback.');
    }
    let received = 0;
    try {
      for (let index = 0; index < ranges.length; index += 1) {
        const part = await store.getSegment(job.id, index);
        const expected = ranges[index];
        if (!part || part.index !== index || part.start !== expected.start || part.end !== expected.end || part.bytes.byteLength !== expected.length) {
          throw new Error(`Stored segment ${index + 1} did not pass final save validation.`);
        }
        hasher.update(part.bytes);
        received += part.bytes.byteLength;
        if (writable) await writable.write(part.bytes);
        else blobParts.push(part.bytes);
      }
      const digest = hasher.digest();
      if (received !== stored.totalBytes || digest !== stored.sha256) throw new Error('Final saved bytes failed LocalCache SHA-256 verification. No completion was recorded.');
      if (writable) {
        await writable.close();
        writable = null;
        const savedFile = await filePicker.getFile();
        if (savedFile.size !== stored.totalBytes) throw new Error('The saved file size did not match the verified download.');
        const savedHasher = new IncrementalSha256();
        const reader = savedFile.stream().getReader();
        let savedBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            savedHasher.update(value);
            savedBytes += value.byteLength;
          }
        } finally { reader.releaseLock(); }
        if (savedBytes !== stored.totalBytes || savedHasher.digest() !== stored.sha256) {
          throw new Error('Read-back verification of the saved file failed. The queue item remains available.');
        }
      } else {
        const blob = new Blob(blobParts, { type: stored.contentType || 'application/octet-stream' });
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a'); anchor.href = objectUrl; anchor.download = stored.filename || 'download'; anchor.hidden = true;
        document.body.append(anchor); anchor.click(); anchor.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
        if (!window.confirm('The verified file was sent to the browser download UI. Did the browser accept the file download?')) {
          feedback('The queue item remains available. Confirm the file saved before marking it complete.');
          return;
        }
      }
      await send({ type: COMMANDS.DOWNLOAD_QUEUE_SAVED, id: job.id, sha256: digest });
      feedback('The verified file was saved. LocalCache removed its encrypted partial segments; the browser’s separate download history is unaffected unless an adopted native transfer was superseded.');
      await refresh({ quiet: true });
    } catch (error) {
      try { await writable?.abort?.(); } catch { /* Partial output is discarded where supported. */ }
      throw error;
    }
  }

  async function runJobAction(target) {
    const id = target.dataset.jobId;
    const job = state.jobs.find((entry) => entry.id === id);
    if (!job) return;
    target.disabled = true;
    try {
      const action = target.dataset.queueAction;
      if (action === 'save') {
        await saveJob(job);
      } else if (action === 'refresh-url') {
        const url = window.prompt('Paste the fresh HTTP/HTTPS download URL. LocalCache will not reload the page or replay a form.');
        if (url === null) return;
        await send({ type: COMMANDS.DOWNLOAD_QUEUE_REFRESH_URL, id, url });
        feedback('Fresh URL added. LocalCache is probing it again; previous partial segments were cleared.');
        await refresh({ quiet: true });
      } else {
        const command = {
          pause: COMMANDS.DOWNLOAD_QUEUE_PAUSE,
          resume: COMMANDS.DOWNLOAD_QUEUE_RESUME,
          native: COMMANDS.DOWNLOAD_QUEUE_NATIVE_FALLBACK,
          cancel: COMMANDS.DOWNLOAD_QUEUE_CANCEL
        }[action];
        if (!command) return;
        await send({ type: command, id });
        feedback(action === 'native' ? 'The browser-native download fallback was requested.' : `Queue job ${action} request completed.`);
        await refresh({ quiet: true });
      }
    } catch (error) {
      feedback(`Queue action failed: ${error.message}`);
      await refresh({ quiet: true });
    } finally {
      target.disabled = false;
    }
  }

  container.addEventListener('click', (event) => {
    const target = event.target.closest('[data-queue-action]');
    if (!target || !container.contains(target)) return;
    const action = target.dataset.queueAction;
    if (action === 'add') void addManual().catch((error) => feedback(error.message));
    else if (action === 'toggle-interception') void toggleInterception().catch((error) => feedback(error.message));
    else if (action === 'refresh') void refresh().catch((error) => feedback(error.message));
    else void runJobAction(target);
  });
  container.querySelector('#localcache-queue-url').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); void addManual().catch((error) => feedback(error.message)); }
  });

  function updatePolling() {
    const active = state.jobs.some((job) => ['queued', 'waiting-native', 'preparing', 'downloading', 'verifying'].includes(job.state));
    if (active && state.timer === null) state.timer = setInterval(() => { void refresh({ quiet: true }); }, REFRESH_INTERVAL_MS);
    else if (!active && state.timer !== null) { clearInterval(state.timer); state.timer = null; }
  }
  const onVisible = () => { if (document.visibilityState === 'visible') void refresh({ quiet: true }); else updatePolling(); };
  document.addEventListener('visibilitychange', onVisible);

  if (storeError) feedback(storeError);
  void refresh();
  return {
    refresh,
    dispose() {
      state.disposed = true;
      if (state.timer !== null) clearInterval(state.timer);
      document.removeEventListener('visibilitychange', onVisible);
      container.remove();
    }
  };
}
