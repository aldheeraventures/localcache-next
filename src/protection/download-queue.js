import { validateDownloadUrl } from './download-manager.js';

export const DOWNLOAD_JOB_STATES = Object.freeze([
  'queued', 'waiting-native', 'preparing', 'downloading', 'verifying', 'paused', 'needs-refresh',
  'ready-to-save', 'saved', 'native-fallback', 'native-complete', 'failed', 'cancelled'
]);

const ACTIVE_STATES = new Set(['queued', 'waiting-native', 'preparing', 'downloading', 'paused', 'needs-refresh']);
const TERMINAL_STATES = new Set(['saved', 'native-complete', 'cancelled']);
const SAFE_NATIVE_DANGER = new Set(['safe', 'accepted', 'unknown']);

export const DOWNLOAD_QUEUE_LIMIT = 100;
export const DOWNLOAD_SEGMENT_BYTES = 4 * 1024 * 1024;
export const DOWNLOAD_MAX_SEGMENTS = 256;
export const DOWNLOAD_MAX_BYTES = 1024 * 1024 * 1024;
export const DOWNLOAD_MAX_BLOB_SAVE_BYTES = 128 * 1024 * 1024;
export const DOWNLOAD_SEGMENT_CONCURRENCY = 4;
export const DOWNLOAD_JOB_CONCURRENCY = 1;

export function isSafeDownloadDanger(value) {
  return SAFE_NATIVE_DANGER.has(value ?? 'unknown');
}

export function normalizeDownloadJobState(value) {
  return DOWNLOAD_JOB_STATES.includes(value) ? value : 'failed';
}

export function isActiveDownloadJob(job) {
  return Boolean(job && ACTIVE_STATES.has(job.state));
}

export function isTerminalDownloadJobState(state) {
  return TERMINAL_STATES.has(state);
}

export function isTerminalDownloadJob(job) {
  return Boolean(job && isTerminalDownloadJobState(job.state));
}

export function getDownloadJobProgress(job) {
  if (!job || !Number.isFinite(job.totalBytes) || job.totalBytes <= 0) return null;
  const completed = Number.isFinite(job.receivedBytes) ? job.receivedBytes : 0;
  return Math.max(0, Math.min(100, completed / job.totalBytes * 100));
}

export function validateDownloadJobInput(input) {
  const url = validateDownloadUrl(input?.url);
  if (!url) return { ok: false, error: 'Only valid HTTP or HTTPS GET URLs can enter the LocalCache queue.' };
  const source = ['manual', 'click'].includes(input?.source) ? input.source : 'manual';
  if (source === 'click') {
    if (!Number.isSafeInteger(input.sourceTabId) || input.sourceTabId < 0
      || input.sourceFrameId !== 0
      || typeof input.sourceElementKey !== 'string'
      || !/^[a-f0-9-]{16,80}$/i.test(input.sourceElementKey)) {
      return { ok: false, error: 'The intercepted download is missing exact, top-frame click provenance.' };
    }
  }
  return { ok: true, value: {
    url,
    source,
    sourceTabId: source === 'click' ? input.sourceTabId : null,
    sourceFrameId: source === 'click' ? 0 : null,
    sourceElementKey: source === 'click' ? input.sourceElementKey : null,
    nativeDownloadId: Number.isSafeInteger(input.nativeDownloadId) ? input.nativeDownloadId : null,
    credentials: source === 'click' ? 'include' : 'include'
  } };
}

export function createDownloadSegmentRanges(totalBytes, segmentBytes = DOWNLOAD_SEGMENT_BYTES) {
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0 || totalBytes > DOWNLOAD_MAX_BYTES
    || !Number.isSafeInteger(segmentBytes) || segmentBytes < 1) return [];
  const count = Math.ceil(totalBytes / segmentBytes);
  if (count < 1 || count > DOWNLOAD_MAX_SEGMENTS) return [];
  return Array.from({ length: count }, (_, index) => {
    const start = index * segmentBytes;
    const end = Math.min(totalBytes - 1, start + segmentBytes - 1);
    return Object.freeze({ index, start, end, length: end - start + 1 });
  });
}

export function canMergeExactDuplicate(existing, fingerprint) {
  return Boolean(existing && typeof fingerprint === 'string'
    && existing.fingerprint === fingerprint
    && ['queued', 'preparing', 'downloading', 'paused', 'needs-refresh', 'ready-to-save', 'native-fallback'].includes(existing.state));
}

export function findDuplicateJob(jobs, fingerprint, { includeCompleted = true } = {}) {
  if (!Array.isArray(jobs) || typeof fingerprint !== 'string') return null;
  return jobs.find((job) => job?.fingerprint === fingerprint
    && (includeCompleted || !TERMINAL_STATES.has(job.state))) ?? null;
}

export function canResumeManagedJob(job) {
  const validator = job?.validator;
  // The transfer coordinator persists validators as typed records, not raw
  // strings. Only a strong ETag can safely authorize If-Range resumption.
  return Boolean(job && ['paused', 'queued', 'downloading', 'preparing'].includes(job.state)
    && Number.isSafeInteger(job.totalBytes) && job.totalBytes > 0
    && validator?.kind === 'etag'
    && typeof validator.value === 'string'
    && /^"[^"\r\n]*"$/.test(validator.value)
    && Array.isArray(job.completedSegments)
    && job.completedSegments.every((index) => Number.isSafeInteger(index) && index >= 0 && index < (job.segmentCount ?? Number.MAX_SAFE_INTEGER)));
}

export function classifyTransferFailure(error) {
  const status = Number(error?.status ?? error?.httpStatus ?? 0);
  if ([401, 403, 410].includes(status)) return 'needs-refresh';
  if (error?.code === 'RESOURCE_CHANGED') return 'needs-refresh';
  if (error?.name === 'AbortError') return 'paused';
  return 'failed';
}

export function buildPublicDownloadJob(job) {
  if (!job || typeof job.id !== 'string') return null;
  return Object.freeze({
    id: job.id,
    state: normalizeDownloadJobState(job.state),
    source: job.source === 'click' ? 'click' : 'manual',
    filename: typeof job.filename === 'string' ? job.filename.slice(0, 180) : 'Download',
    sourceHost: typeof job.sourceHost === 'string' ? job.sourceHost.slice(0, 253) : 'Unknown source',
    contentType: typeof job.contentType === 'string' ? job.contentType.slice(0, 120) : '',
    createdAt: typeof job.createdAt === 'string' ? job.createdAt : '',
    updatedAt: typeof job.updatedAt === 'string' ? job.updatedAt : '',
    totalBytes: Number.isSafeInteger(job.totalBytes) ? job.totalBytes : -1,
    receivedBytes: Number.isSafeInteger(job.receivedBytes) ? job.receivedBytes : 0,
    progress: getDownloadJobProgress(job),
    segmentCount: Number.isSafeInteger(job.segmentCount) ? job.segmentCount : 0,
    completedSegments: Array.isArray(job.completedSegments) ? job.completedSegments.length : 0,
    nativeDownloadId: Number.isSafeInteger(job.nativeDownloadId) ? job.nativeDownloadId : null,
    nativeState: typeof job.nativeState === 'string' ? job.nativeState : '',
    error: typeof job.error === 'string' ? job.error.slice(0, 240) : '',
    redirectCount: Number.isSafeInteger(job.redirectCount) ? Math.min(12, Math.max(0, job.redirectCount)) : 0,
    sha256: typeof job.sha256 === 'string' ? job.sha256 : '',
    serverDigestVerified: job.serverDigestVerified === true,
    canSave: job.state === 'ready-to-save',
    canResume: ['paused', 'queued', 'failed'].includes(job.state) || (job.state === 'native-fallback' && job.nativeState === 'paused'),
    canRefresh: ['needs-refresh', 'failed'].includes(job.state),
    canUseNative: (Number.isSafeInteger(job.nativeDownloadId) || Boolean(job.urlCipher?.ciphertext))
      && ['paused', 'needs-refresh', 'failed', 'ready-to-save', 'queued'].includes(job.state),
    canCancel: ACTIVE_STATES.has(job.state) || ['native-fallback', 'ready-to-save'].includes(job.state)
  });
}

export function isSensitiveDownloadUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!['http:', 'https:'].includes(url.protocol)) return true;
    const hostTokens = url.hostname.toLowerCase().split(/[.-]+/);
    const sensitiveHostTokens = new Set([
      'bank', 'banking', 'account', 'accounts', 'login', 'signin', 'auth', 'oauth',
      'pay', 'payment', 'payments', 'checkout', 'wallet', 'identity', 'id', 'kyc',
      'aadhaar', 'uidai', 'digilocker', 'passport', 'tax', 'income-tax', 'gst',
      'upi', 'netbanking', 'secure', 'medical', 'health', 'insurance'
    ]);
    const sensitivePattern = /(?:^|[^a-z0-9])(?:bank|banking|netbank|payment|payments|checkout|wallet|kyc|aadhaar|uidai|digilocker|passport|identity|auth|oauth|signin|login|netbanking|upi|razorpay|payu|tax|gst|insurance|medical|health)(?:$|[^a-z0-9])/i;
    const sensitiveHostPattern = /(?:bank|banking|netbank|payment|checkout|wallet|kyc|aadhaar|uidai|digilocker|passport|identity|auth|signin|securelogin|razorpay|payu)/i;
    if (hostTokens.some((token) => sensitiveHostTokens.has(token) || sensitiveHostPattern.test(token))) return true;
    if (sensitivePattern.test(url.pathname)) return true;
    // Some identity/payment flows use generic download endpoints and place the
    // sensitive workflow marker only in query parameters. Inspect bounded
    // keys/values without storing or exposing the query itself.
    let inspected = 0;
    for (const [key, value] of url.searchParams) {
      inspected += 1;
      if (inspected > 32) break;
      if (sensitivePattern.test(key) || sensitivePattern.test(value.slice(0, 256))) return true;
    }
    return false;
  } catch {
    return true;
  }
}
