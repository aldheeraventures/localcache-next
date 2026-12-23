import {
  DOWNLOAD_MAX_BYTES,
  DOWNLOAD_SEGMENT_BYTES,
  createDownloadSegmentRanges
} from './download-queue.js';
import { validateDownloadUrl } from './download-manager.js';

export class DownloadTransferError extends Error {
  constructor(message, { code = 'TRANSFER_FAILED', status = 0 } = {}) {
    super(message);
    this.name = 'DownloadTransferError';
    this.code = code;
    this.status = status;
  }
}

export function parseContentRange(value) {
  if (typeof value !== 'string') return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(value.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (![start, end, total].every(Number.isSafeInteger) || start < 0 || end < start || total <= end) return null;
  return Object.freeze({ start, end, total, length: end - start + 1 });
}

export function parseStrongValidator(headers) {
  const etag = headers?.get?.('etag')?.trim();
  // Only a strong ETag is accepted for byte-for-byte resume. Last-Modified can
  // have one-second granularity and is not strong enough for this multi-request
  // integrity contract, so absence of a strong ETag triggers native fallback.
  if (etag && !/^W\//i.test(etag) && /^".*"$/.test(etag)) return Object.freeze({ kind: 'etag', value: etag });
  return null;
}

export function parseSha256Digest(headers) {
  // Repr-Digest describes the selected representation. Content-Digest / Digest
  // on a 206 response may describe only that individual message/segment and
  // must not be compared against the assembled complete file.
  const candidate = headers?.get?.('repr-digest');
  if (!candidate) return null;
  const modern = /(?:^|,)\s*sha-256\s*=\s*:([A-Za-z0-9+/]+={0,2}):/i.exec(candidate);
  const legacy = /(?:^|,)\s*sha-256\s*=\s*([A-Za-z0-9+/]+={0,2})/i.exec(candidate);
  const encoded = modern?.[1] ?? legacy?.[1];
  if (!encoded) return null;
  try {
    const binary = atob(encoded);
    if (binary.length !== 32) return null;
    return [...binary].map((character) => character.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}

export function extractFilename(headers, fallbackUrl = '') {
  const disposition = headers?.get?.('content-disposition') ?? '';
  const utf8 = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const quoted = /filename\s*=\s*"([^"]*)"/i.exec(disposition)?.[1];
  const bare = /filename\s*=\s*([^;\s]+)/i.exec(disposition)?.[1];
  let candidate = utf8 ?? quoted ?? bare;
  if (candidate) {
    try { candidate = decodeURIComponent(candidate.replace(/^"|"$/g, '')); } catch { /* use raw filename */ }
  }
  if (!candidate) {
    try { candidate = decodeURIComponent(new URL(fallbackUrl).pathname.split('/').filter(Boolean).at(-1) ?? ''); }
    catch { candidate = ''; }
  }
  candidate = String(candidate || 'download').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/\.+$/g, '').trim();
  return (candidate || 'download').slice(0, 180);
}

function validateNoDowngrade(originalUrl, finalUrl) {
  const original = new URL(originalUrl);
  const final = new URL(finalUrl);
  return ['http:', 'https:'].includes(final.protocol)
    && !(original.protocol === 'https:' && final.protocol !== 'https:')
    && !final.username && !final.password;
}

async function cancelBody(response) {
  try { await response.body?.cancel?.(); } catch { /* Response may already be consumed. */ }
}

export async function probeRangeSupport(rawUrl, {
  fetchImpl = globalThis.fetch,
  signal,
  credentials = 'include',
  previousValidator = null,
  maxBytes = DOWNLOAD_MAX_BYTES,
  segmentBytes = DOWNLOAD_SEGMENT_BYTES
} = {}) {
  const url = validateDownloadUrl(rawUrl);
  if (!url || typeof fetchImpl !== 'function') throw new DownloadTransferError('The download URL or Fetch API is unavailable.');
  const headers = new Headers({ Range: 'bytes=0-0' });
  if (previousValidator?.kind === 'etag' || previousValidator?.kind === 'last-modified') {
    headers.set('If-Range', previousValidator.value);
  }
  let response;
  try {
    response = await fetchImpl(url, { method: 'GET', headers, credentials, redirect: 'follow', cache: 'no-store', signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new DownloadTransferError(`The range probe failed: ${error?.message ?? 'network or host permission error'}.`);
  }

  if (response.status === 401 || response.status === 403 || response.status === 410) {
    await cancelBody(response);
    throw new DownloadTransferError('The download link has expired or requires refreshed authorization.', { code: 'URL_EXPIRED', status: response.status });
  }
  if (response.status !== 206) {
    await cancelBody(response);
    if (previousValidator && response.status === 200) {
      throw new DownloadTransferError('The resource changed since the previous segments were saved. Refresh the source URL before continuing.', { code: 'RESOURCE_CHANGED', status: response.status });
    }
    throw new DownloadTransferError('The server did not honor a one-byte Range request. The browser-native downloader must be used.', { code: 'RANGE_UNSUPPORTED', status: response.status });
  }

  if (!validateNoDowngrade(url, response.url || url)) {
    await cancelBody(response);
    throw new DownloadTransferError('The download redirect would reduce transport security or use an unsupported URL scheme.', { code: 'UNSAFE_REDIRECT' });
  }
  const range = parseContentRange(response.headers.get('content-range'));
  if (!range || range.start !== 0 || range.end !== 0 || range.length !== 1) {
    await cancelBody(response);
    throw new DownloadTransferError('The server returned invalid Content-Range metadata.', { code: 'RANGE_MISMATCH' });
  }
  if (range.total > maxBytes) {
    await cancelBody(response);
    throw new DownloadTransferError('The resource exceeds the configured LocalCache segmented-transfer ceiling.', { code: 'RESOURCE_TOO_LARGE' });
  }
  const encoding = (response.headers.get('content-encoding') ?? 'identity').trim().toLowerCase();
  if (encoding && encoding !== 'identity') {
    await cancelBody(response);
    throw new DownloadTransferError('The server compressed the ranged representation; byte offsets cannot be trusted.', { code: 'ENCODED_RANGE' });
  }
  const validator = parseStrongValidator(response.headers);
  if (!validator) {
    await cancelBody(response);
    throw new DownloadTransferError('The server did not provide a strong ETag required for safe segmented transfers.', { code: 'NO_STABLE_VALIDATOR' });
  }
  if (previousValidator && (previousValidator.kind !== validator.kind || previousValidator.value !== validator.value)) {
    await cancelBody(response);
    throw new DownloadTransferError('The server validator changed. Saved segments were not combined.', { code: 'RESOURCE_CHANGED' });
  }
  const firstByte = new Uint8Array(await response.arrayBuffer());
  if (firstByte.byteLength !== 1) throw new DownloadTransferError('The one-byte range probe returned an unexpected body length.', { code: 'RANGE_MISMATCH' });

  const segments = createDownloadSegmentRanges(range.total, segmentBytes);
  if (!segments.length) throw new DownloadTransferError('The resource exceeds this browser adapter’s safe managed-transfer limits.', { code: 'RESOURCE_TOO_LARGE' });
  return Object.freeze({
    url: response.url || url,
    totalBytes: range.total,
    validator,
    filename: extractFilename(response.headers, response.url || url),
    contentType: (response.headers.get('content-type') ?? '').slice(0, 120),
    expectedSha256: parseSha256Digest(response.headers),
    segments
  });
}

export async function fetchValidatedSegment(url, segment, validator, {
  fetchImpl = globalThis.fetch,
  signal,
  credentials = 'include',
  expectedFinalUrl = url,
  totalBytes
} = {}) {
  const headers = new Headers({ Range: `bytes=${segment.start}-${segment.end}` });
  headers.set('If-Range', validator.value);
  let response;
  try {
    response = await fetchImpl(url, { method: 'GET', headers, credentials, redirect: 'follow', cache: 'no-store', signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new DownloadTransferError(`Segment ${segment.index + 1} failed: ${error?.message ?? 'network error'}.`);
  }
  if ([401, 403, 410].includes(response.status)) {
    await cancelBody(response);
    throw new DownloadTransferError('The signed download URL expired while a segment was being fetched.', { code: 'URL_EXPIRED', status: response.status });
  }
  if (response.status !== 206) {
    await cancelBody(response);
    throw new DownloadTransferError('The server no longer honors the saved byte ranges. The partial file was not accepted.', { code: 'RESOURCE_CHANGED', status: response.status });
  }
  if (response.url !== expectedFinalUrl) {
    await cancelBody(response);
    throw new DownloadTransferError('The range request redirected to a different resource. A fresh click or URL is required.', { code: 'RESOURCE_CHANGED' });
  }
  const range = parseContentRange(response.headers.get('content-range'));
  if (!range || range.start !== segment.start || range.end !== segment.end || range.total !== totalBytes || range.length !== segment.length) {
    await cancelBody(response);
    throw new DownloadTransferError('The server returned a mismatched Content-Range. The segment was rejected.', { code: 'RANGE_MISMATCH' });
  }
  const currentValidator = parseStrongValidator(response.headers);
  if (!currentValidator || currentValidator.kind !== validator.kind || currentValidator.value !== validator.value) {
    await cancelBody(response);
    throw new DownloadTransferError('The file validator changed during transfer. The segment was rejected.', { code: 'RESOURCE_CHANGED' });
  }
  const encoding = (response.headers.get('content-encoding') ?? 'identity').trim().toLowerCase();
  if (encoding && encoding !== 'identity') {
    await cancelBody(response);
    throw new DownloadTransferError('A segment used an encoded representation and was rejected.', { code: 'ENCODED_RANGE' });
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength !== segment.length) {
    throw new DownloadTransferError('The response body length did not match Content-Range.', { code: 'RANGE_MISMATCH' });
  }
  return bytes;
}
