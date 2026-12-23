import { validateDownloadUrl } from './download-manager.js';
import {
  DOWNLOAD_QUEUE_LIMIT,
  buildPublicDownloadJob,
  canMergeExactDuplicate,
  findDuplicateJob,
  isTerminalDownloadJobState,
  validateDownloadJobInput
} from './download-queue.js';

const DB_NAME = 'localcache-next-download-queue';
const DB_VERSION = 1;
const JOBS_STORE = 'jobs';
const SEGMENTS_STORE = 'segments';
const META_STORE = 'meta';
const URL_SALT_KEY = 'url-encryption-salt-v1';
const KDF_ITERATIONS = 210_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Download queue database request failed.'));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Download queue database transaction failed.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Download queue database transaction was aborted.'));
  });
}

function toHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function sourceKey(job) {
  if (job.source !== 'click' || !Number.isSafeInteger(job.sourceTabId)
    || !Number.isInteger(job.sourceFrameId) || !job.sourceElementKey) return null;
  return `${job.sourceTabId}:${job.sourceFrameId}:${job.sourceElementKey}`;
}

function safeFilename(value) {
  return String(value || 'download').split(/[\\/]/).filter(Boolean).at(-1)
    ?.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 180) || 'download';
}

function sourceState(input, source) {
  return source === 'click' && input?.initialState === 'waiting-native' ? 'waiting-native' : 'queued';
}

export class DownloadJobStore {
  constructor({ indexedDB = globalThis.indexedDB, cryptoProvider = globalThis.crypto, getInstallCode } = {}) {
    if (!indexedDB?.open || !cryptoProvider?.subtle || typeof getInstallCode !== 'function') {
      throw new Error('Encrypted LocalCache download storage requires IndexedDB, Web Crypto and the install identity.');
    }
    this.indexedDB = indexedDB;
    this.crypto = cryptoProvider;
    this.getInstallCode = getInstallCode;
    this.databasePromise = null;
    this.keyPromise = null;
    this.createQueue = Promise.resolve();
  }

  async open() {
    if (!this.databasePromise) {
      this.databasePromise = new Promise((resolve, reject) => {
        const request = this.indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(JOBS_STORE)) db.createObjectStore(JOBS_STORE, { keyPath: 'id' });
          if (!db.objectStoreNames.contains(SEGMENTS_STORE)) {
            const segments = db.createObjectStore(SEGMENTS_STORE, { keyPath: 'id' });
            segments.createIndex('jobId', 'jobId', { unique: false });
          }
          if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE);
        };
        request.onsuccess = () => {
          request.result.onversionchange = () => request.result.close();
          resolve(request.result);
        };
        request.onerror = () => reject(request.error ?? new Error('Could not open the encrypted download queue.'));
        request.onblocked = () => reject(new Error('The download queue database is blocked by another browser operation.'));
      }).catch((error) => {
        this.databasePromise = null;
        throw error;
      });
    }
    return this.databasePromise;
  }

  async getEncryptionKey() {
    if (!this.keyPromise) {
      this.keyPromise = (async () => {
        const db = await this.open();
        const readTx = db.transaction(META_STORE, 'readonly');
        const readDone = transactionDone(readTx);
        let salt = await requestResult(readTx.objectStore(META_STORE).get(URL_SALT_KEY));
        await readDone;
        if (!salt) {
          const candidate = this.crypto.getRandomValues(new Uint8Array(32));
          const tx = db.transaction(META_STORE, 'readwrite');
          const done = transactionDone(tx);
          const meta = tx.objectStore(META_STORE);
          const winner = await requestResult(meta.get(URL_SALT_KEY));
          if (winner) salt = winner;
          else {
            meta.put(candidate, URL_SALT_KEY);
            salt = candidate;
          }
          await done;
        }
        const installCode = await this.getInstallCode();
        if (typeof installCode !== 'string' || installCode.length < 20) throw new Error('The LocalCache install identity is unavailable; download URLs cannot be protected at rest.');
        const material = await this.crypto.subtle.importKey('raw', encoder.encode(installCode), 'PBKDF2', false, ['deriveKey']);
        return this.crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt, iterations: KDF_ITERATIONS, hash: 'SHA-256' },
          material,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt']
        );
      })().catch((error) => {
        this.keyPromise = null;
        throw error;
      });
    }
    return this.keyPromise;
  }

  async encryptBytes(bytes, additionalData) {
    const key = await this.getEncryptionKey();
    const iv = this.crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await this.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(additionalData), tagLength: 128 },
      key,
      bytes
    );
    return { iv, ciphertext };
  }

  async decryptBytes(record, additionalData) {
    const key = await this.getEncryptionKey();
    try {
      const plaintext = await this.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: record.iv, additionalData: encoder.encode(additionalData), tagLength: 128 },
        key,
        record.ciphertext
      );
      return new Uint8Array(plaintext);
    } catch {
      throw new Error('A queued download URL or segment could not be decrypted. The stored data was left unchanged.');
    }
  }

  async fingerprint(url) {
    return toHex(new Uint8Array(await this.crypto.subtle.digest('SHA-256', encoder.encode(url))));
  }

  async encryptUrl(id, url) {
    const validated = validateDownloadUrl(url);
    if (!validated) throw new Error('The download URL is invalid.');
    const encrypted = await this.encryptBytes(encoder.encode(validated), `LocalCache download URL v1:${id}`);
    return { iv: encrypted.iv, ciphertext: encrypted.ciphertext };
  }

  async decryptUrl(job) {
    if (!job?.urlCipher?.iv || !job?.urlCipher?.ciphertext) throw new Error('This queued job has no recoverable URL. Refresh it with a new URL.');
    return decoder.decode(await this.decryptBytes(job.urlCipher, `LocalCache download URL v1:${job.id}`));
  }

  async listInternal() {
    const db = await this.open();
    const tx = db.transaction(JOBS_STORE, 'readonly');
    const done = transactionDone(tx);
    const jobs = await requestResult(tx.objectStore(JOBS_STORE).getAll());
    await done;
    return jobs.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  async list() {
    return (await this.listInternal()).map(buildPublicDownloadJob).filter(Boolean);
  }

  async get(id) {
    const db = await this.open();
    const tx = db.transaction(JOBS_STORE, 'readonly');
    const done = transactionDone(tx);
    const job = await requestResult(tx.objectStore(JOBS_STORE).get(id));
    await done;
    return job ?? null;
  }

  create(input) {
    const operation = this.createQueue.then(() => this.createInternal(input));
    this.createQueue = operation.catch(() => {});
    return operation;
  }

  async createInternal(input) {
    const validation = validateDownloadJobInput(input);
    if (!validation.ok) throw new Error(validation.error);
    const url = validation.value.url;
    const fingerprint = await this.fingerprint(url);
    const all = await this.listInternal();
    const duplicate = findDuplicateJob(all, fingerprint, { includeCompleted: true });
    if (duplicate && input.allowDuplicate !== true) return { duplicate: buildPublicDownloadJob(duplicate) };
    if (all.length >= DOWNLOAD_QUEUE_LIMIT) {
      const removable = all.filter((job) => ['saved', 'native-complete', 'cancelled', 'failed'].includes(job.state));
      if (!removable.length) throw new Error(`The queue is full (${DOWNLOAD_QUEUE_LIMIT} jobs). Complete or cancel an existing job first.`);
      await this.delete(removable.at(-1).id);
    }
    const id = this.crypto.randomUUID();
    const urlCipher = await this.encryptUrl(id, url);
    const now = new Date().toISOString();
    let parsed;
    try { parsed = new URL(url); } catch { parsed = null; }
    const job = {
      id, schemaVersion: 1, source: validation.value.source,
      sourceTabId: validation.value.sourceTabId,
      sourceFrameId: validation.value.sourceFrameId,
      sourceElementKey: validation.value.sourceElementKey,
      nativeDownloadId: validation.value.nativeDownloadId,
      nativeState: '',
      state: sourceState(input, validation.value.source),
      createdAt: now, updatedAt: now,
      sourceHost: parsed?.hostname ?? 'Unknown source',
      filename: safeFilename(input.filename || parsed?.pathname.split('/').filter(Boolean).at(-1)),
      contentType: '', totalBytes: -1, receivedBytes: 0,
      segmentCount: 0, completedSegments: [],
      validator: null, expectedSha256: null, sha256: '', serverDigestVerified: false,
      fingerprint, urlCipher,
      credentials: validation.value.credentials,
      redirectCount: Number.isSafeInteger(input.redirectCount) ? Math.min(12, input.redirectCount) : 0,
      redirectHosts: Array.isArray(input.redirectHosts) ? input.redirectHosts.filter((host) => typeof host === 'string').slice(0, 12) : [],
      error: '', retryCount: 0
    };
    const db = await this.open();
    const tx = db.transaction(JOBS_STORE, 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore(JOBS_STORE).add(job);
    await done;
    return { job: buildPublicDownloadJob(job) };
  }

  async update(id, patch) {
    const allowed = new Set([
      'state', 'filename', 'contentType', 'totalBytes', 'receivedBytes', 'segmentCount',
      'completedSegments', 'validator', 'expectedSha256', 'sha256', 'serverDigestVerified',
      'nativeDownloadId', 'nativeState', 'error', 'retryCount', 'fingerprint', 'urlCipher',
      'sourceHost', 'redirectCount', 'redirectHosts'
    ]);
    if (!patch || Object.keys(patch).some((key) => !allowed.has(key))) throw new Error('The queue update contains an unsupported field.');
    const db = await this.open();
    const tx = db.transaction(JOBS_STORE, 'readwrite');
    const done = transactionDone(tx);
    const store = tx.objectStore(JOBS_STORE);
    const current = await requestResult(store.get(id));
    if (!current) { await done; return null; }
    if (isTerminalDownloadJobState(current.state) && patch.state && patch.state !== current.state) {
      await done;
      return buildPublicDownloadJob(current);
    }
    const next = {
      ...current,
      ...patch,
      state: patch.state ? patch.state : current.state,
      completedSegments: Array.isArray(patch.completedSegments) ? [...new Set(patch.completedSegments.filter(Number.isSafeInteger))].sort((a, b) => a - b) : current.completedSegments,
      updatedAt: new Date().toISOString()
    };
    store.put(next);
    await done;
    return buildPublicDownloadJob(next);
  }

  async replaceUrl(id, rawUrl, { clearSegments = true, state = 'queued' } = {}) {
    const job = await this.get(id);
    if (!job) throw new Error('The queued download no longer exists.');
    if (isTerminalDownloadJobState(job.state)) throw new Error('A completed or cancelled queue item cannot be replaced. Add a new job instead.');
    if (!['queued', 'waiting-native'].includes(state) || (state === 'waiting-native' && job.source !== 'click')) throw new Error('The replacement queue state is invalid.');
    const url = validateDownloadUrl(rawUrl);
    if (!url) throw new Error('Paste a valid fresh HTTP or HTTPS download URL.');
    const [urlCipher, fingerprint] = await Promise.all([this.encryptUrl(id, url), this.fingerprint(url)]);
    if (clearSegments) await this.clearSegments(id);
    let parsed;
    try { parsed = new URL(url); } catch { parsed = null; }
    return this.update(id, {
      urlCipher, fingerprint, sourceHost: parsed?.hostname ?? 'Unknown source',
      state, totalBytes: -1, receivedBytes: 0, segmentCount: 0,
      completedSegments: [], validator: null, expectedSha256: null, sha256: '',
      serverDigestVerified: false, error: '', retryCount: (job.retryCount ?? 0) + 1
    });
  }

  async findBySource({ sourceTabId, sourceFrameId = 0, sourceElementKey }) {
    const jobs = await this.listInternal();
    return jobs.find((job) => sourceKey(job) === `${sourceTabId}:${sourceFrameId}:${sourceElementKey}`
      && ['waiting-native', 'needs-refresh', 'failed'].includes(job.state)) ?? null;
  }

  async putSegment(jobId, index, start, end, bytes) {
    if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(start) || start < 0
      || !Number.isSafeInteger(end) || end < start || !(bytes instanceof Uint8Array) || bytes.byteLength !== end - start + 1) {
      throw new Error('A download segment failed its local length validation.');
    }
    const encrypted = await this.encryptBytes(bytes, `LocalCache download segment v1:${jobId}:${index}:${start}-${end}`);
    const db = await this.open();
    const tx = db.transaction([JOBS_STORE, SEGMENTS_STORE], 'readwrite');
    const done = transactionDone(tx);
    const jobStore = tx.objectStore(JOBS_STORE);
    const job = await requestResult(jobStore.get(jobId));
    if (!job || ['cancelled', 'saved', 'native-complete'].includes(job.state)) {
      tx.abort();
      try { await done; } catch { /* expected abort */ }
      throw new Error('The download job is no longer accepting managed segments.');
    }
    tx.objectStore(SEGMENTS_STORE).put({
      id: `${jobId}:${index}`, jobId, index, start, end, iv: encrypted.iv, ciphertext: encrypted.ciphertext
    });
    const completed = new Set(job.completedSegments ?? []);
    const alreadyCompleted = completed.has(index);
    completed.add(index);
    job.completedSegments = [...completed].sort((a, b) => a - b);
    if (!alreadyCompleted) job.receivedBytes = Math.min(job.totalBytes, job.receivedBytes + bytes.byteLength);
    job.updatedAt = new Date().toISOString();
    jobStore.put(job);
    await done;
    return buildPublicDownloadJob(job);
  }

  async getSegment(jobId, index) {
    const db = await this.open();
    const tx = db.transaction(SEGMENTS_STORE, 'readonly');
    const done = transactionDone(tx);
    const row = await requestResult(tx.objectStore(SEGMENTS_STORE).get(`${jobId}:${index}`));
    await done;
    if (!row) return null;
    const bytes = await this.decryptBytes(row, `LocalCache download segment v1:${jobId}:${row.index}:${row.start}-${row.end}`);
    if (bytes.byteLength !== row.end - row.start + 1) throw new Error(`Stored segment ${row.index + 1} failed length validation.`);
    return { index: row.index, start: row.start, end: row.end, bytes };
  }

  async getSegments(jobId) {
    const db = await this.open();
    const tx = db.transaction(SEGMENTS_STORE, 'readonly');
    const done = transactionDone(tx);
    const request = tx.objectStore(SEGMENTS_STORE).index('jobId').getAll(jobId);
    const rows = await requestResult(request);
    await done;
    rows.sort((a, b) => a.index - b.index);
    const result = [];
    for (const row of rows) {
      const bytes = await this.decryptBytes(row, `LocalCache download segment v1:${jobId}:${row.index}:${row.start}-${row.end}`);
      if (bytes.byteLength !== row.end - row.start + 1) throw new Error(`Stored segment ${row.index + 1} failed length validation.`);
      result.push({ index: row.index, start: row.start, end: row.end, bytes });
    }
    return result;
  }

  async clearSegments(jobId) {
    const db = await this.open();
    const tx = db.transaction(SEGMENTS_STORE, 'readwrite');
    const done = transactionDone(tx);
    const store = tx.objectStore(SEGMENTS_STORE);
    const rows = await requestResult(store.index('jobId').getAllKeys(jobId));
    for (const key of rows) store.delete(key);
    await done;
  }

  async delete(id) {
    await this.clearSegments(id);
    const db = await this.open();
    const tx = db.transaction(JOBS_STORE, 'readwrite');
    const done = transactionDone(tx);
    tx.objectStore(JOBS_STORE).delete(id);
    await done;
  }

  async markRecovered() {
    const jobs = await this.listInternal();
    const active = jobs.filter((job) => ['preparing', 'downloading', 'verifying'].includes(job.state));
    const waiting = jobs.filter((job) => job.state === 'waiting-native');
    for (const job of active) await this.update(job.id, { state: 'queued', error: 'Recovered after the extension restarted; uncommitted ranges will be requested again.' });
    for (const job of waiting) await this.update(job.id, { state: 'failed', error: 'The click-to-download handoff was interrupted by an extension restart. The browser-native transfer was left untouched; click the original link again to retry.' });
    return active.length + waiting.length;
  }
}
