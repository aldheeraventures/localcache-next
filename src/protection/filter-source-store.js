import { FILTER_LIMITS, isValidStoredFilterRule, isValidFilterDomain } from './filter-parser.js';
import { FILTER_UPDATE_INTERVAL_DAYS } from '../shared/constants.js';

export const FILTER_SOURCE_STORAGE_KEY = 'localcache.next.filterSources.v1';
export const FILTER_SOURCE_SCHEMA_VERSION = 4;
export const FILTER_RULE_ID_BASE = 2_000_000;
export const FILTER_RULES_PER_SOURCE = 500;
export const FILTER_RULE_PRIORITY = 20;

function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

export function validateFilterSourceUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 2_048) throw new Error('Enter a valid HTTPS filter-source URL.');
  let url;
  try { url = new URL(rawUrl); } catch { throw new Error('Enter a valid HTTPS filter-source URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.port && url.port !== '443')) {
    throw new Error('Filter sources must use HTTPS without credentials, query strings, fragments or non-standard ports.');
  }
  const hostname = url.hostname.toLowerCase();
  if (!hostname.includes('.') || hostname.endsWith('.') || hostname === 'localhost' || ['.localhost', '.local', '.internal', '.lan', '.test', '.example', '.invalid', '.private', '.corp', '.intranet', '.home.arpa'].some((suffix) => hostname.endsWith(suffix)) || hostname === 'home.arpa' || hostname.endsWith('.home.arpa') || hostname.endsWith('.onion') || /^\d+(?:\.\d+){3}$/.test(hostname) || hostname.includes(':')) {
    throw new Error('Private, local and IP-address filter-source hosts are not supported.');
  }
  return url;
}

function sanitizeOptionalText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

export function validateFilterMetadataUrl(value, label = 'Metadata URL') {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > 2_048) throw new Error(`${label} must be a valid HTTPS URL.`);
  let url;
  try { url = new URL(value); } catch { throw new Error(`${label} must be a valid HTTPS URL.`); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.port && url.port !== '443') || !url.hostname.includes('.') || /^\d+(?:\.\d+){3}$/.test(url.hostname) || url.hostname.includes(':') || url.hostname.endsWith('.onion') || ['.localhost', '.local', '.internal', '.lan', '.test', '.example', '.invalid', '.private', '.corp', '.intranet', '.home.arpa'].some((suffix) => url.hostname.endsWith(suffix))) {
    throw new Error(`${label} must be HTTPS without credentials, query strings, fragments or local/IP hosts.`);
  }
  return url.toString();
}

function sanitizeSource(source) {
  if (!isRecord(source) || typeof source.id !== 'string' || !/^[a-f0-9-]{16,80}$/i.test(source.id)) return null;
  if (!Number.isInteger(source.slot) || source.slot < 0 || source.slot >= FILTER_LIMITS.maxSources) return null;
  let url;
  try { url = validateFilterSourceUrl(source.url); } catch { return null; }
  if (typeof source.name !== 'string' || !source.name.trim() || source.name.length > 80) return null;
  if (!Array.isArray(source.rules) || source.rules.length > FILTER_LIMITS.maxRules) return null;
  if (source.rules.some((rule) => !isValidStoredFilterRule(rule, source.slot))) return null;
  if (new Set(source.rules.map((rule) => rule.id)).size !== source.rules.length) return null;
  const count = source.rules.reduce((sum, rule) => sum + rule.condition.requestDomains.length, 0);
  if (count > FILTER_LIMITS.maxDomains) return null;
  return {
    id: source.id,
    slot: source.slot,
    url: url.toString(),
    name: source.name.trim(),
    publisher: sanitizeOptionalText(source.publisher, 120),
    publisherUrl: (() => { try { return validateFilterMetadataUrl(source.publisherUrl, 'Publisher URL'); } catch { return ''; } })(),
    license: sanitizeOptionalText(source.license, 120),
    licenseUrl: (() => { try { return validateFilterMetadataUrl(source.licenseUrl, 'License URL'); } catch { return ''; } })(),
    reviewStatus: source.reviewStatus === 'reviewed-by-user' && typeof source.reviewedAt === 'string' && Number.isFinite(Date.parse(source.reviewedAt)) ? 'reviewed-by-user' : 'unreviewed',
    reviewedAt: source.reviewStatus === 'reviewed-by-user' && typeof source.reviewedAt === 'string' && Number.isFinite(Date.parse(source.reviewedAt)) ? source.reviewedAt.slice(0, 40) : null,
    domainPreview: Array.isArray(source.domainPreview) ? [...new Set(source.domainPreview.filter(isValidFilterDomain))].slice(0, 40) : [...new Set(source.rules.flatMap((rule) => rule.condition.requestDomains))].sort().slice(0, 40),
    enabled: source.enabled === true,
    rules: source.rules,
    domainCount: Number.isInteger(source.domainCount) ? Math.max(0, Math.min(source.domainCount, FILTER_LIMITS.maxDomains)) : count,
    unsupportedLineCount: Number.isInteger(source.unsupportedLineCount) ? Math.max(0, Math.min(source.unsupportedLineCount, 100_000)) : 0,
    exceptionLineCount: Number.isInteger(source.exceptionLineCount) ? Math.max(0, Math.min(source.exceptionLineCount, 100_000)) : 0,
    ignoredLineCount: Number.isInteger(source.ignoredLineCount) ? Math.max(0, Math.min(source.ignoredLineCount, 100_000)) : 0,
    lastCheckedAt: typeof source.lastCheckedAt === 'string' ? source.lastCheckedAt.slice(0, 40) : null,
    lastUpdatedAt: typeof source.lastUpdatedAt === 'string' ? source.lastUpdatedAt.slice(0, 40) : null,
    etag: typeof source.etag === 'string' ? source.etag.slice(0, 512) : null,
    lastModified: typeof source.lastModified === 'string' ? source.lastModified.slice(0, 128) : null,
    contentHash: typeof source.contentHash === 'string' && /^[a-f0-9]{64}$/i.test(source.contentHash) ? source.contentHash : null,
    autoUpdate: source.enabled === true && source.reviewStatus === 'reviewed-by-user' && source.autoUpdate === true,
    updateIntervalDays: FILTER_UPDATE_INTERVAL_DAYS.includes(source.updateIntervalDays) ? source.updateIntervalDays : 7,
    nextUpdateAt: source.enabled === true && source.reviewStatus === 'reviewed-by-user' && source.autoUpdate === true
      && typeof source.nextUpdateAt === 'string' && Number.isFinite(Date.parse(source.nextUpdateAt)) ? source.nextUpdateAt.slice(0, 40) : null,
    lastAutoUpdateAt: typeof source.lastAutoUpdateAt === 'string' && Number.isFinite(Date.parse(source.lastAutoUpdateAt)) ? source.lastAutoUpdateAt.slice(0, 40) : null,
    updateFailureCount: Number.isInteger(source.updateFailureCount) ? Math.max(0, Math.min(source.updateFailureCount, 12)) : 0,
    lastError: typeof source.lastError === 'string' ? source.lastError.slice(0, 200) : null
  };
}

export function sanitizeFilterSourceState(value) {
  if (!isRecord(value) || ![1, 2, 3, FILTER_SOURCE_SCHEMA_VERSION].includes(value.schemaVersion) || !Array.isArray(value.sources)) {
    return { schemaVersion: FILTER_SOURCE_SCHEMA_VERSION, sources: [] };
  }
  const sources = [];
  const ids = new Set();
  const slots = new Set();
  const urls = new Set();
  for (const raw of value.sources.slice(0, FILTER_LIMITS.maxSources)) {
    const source = sanitizeSource(raw);
    if (!source || ids.has(source.id) || slots.has(source.slot) || urls.has(source.url)) continue;
    ids.add(source.id); slots.add(source.slot); urls.add(source.url);
    sources.push(source);
  }
  return { schemaVersion: FILTER_SOURCE_SCHEMA_VERSION, sources };
}

export class FilterSourceStore {
  constructor(storageArea) {
    this.storage = storageArea;
    this.queue = Promise.resolve();
  }

  async read() {
    const result = await this.storage.get(FILTER_SOURCE_STORAGE_KEY);
    const stored = result?.[FILTER_SOURCE_STORAGE_KEY];
    if (stored === undefined || stored === null) return { schemaVersion: FILTER_SOURCE_SCHEMA_VERSION, sources: [] };
    if (!isRecord(stored) || ![1, 2, 3, FILTER_SOURCE_SCHEMA_VERSION].includes(stored.schemaVersion) || !Array.isArray(stored.sources)) {
      throw new Error(`Filter-source data uses an unsupported schema version; this build supports version ${FILTER_SOURCE_SCHEMA_VERSION}. Data was left unchanged.`);
    }
    const normalized = sanitizeFilterSourceState(stored);
    if (stored.schemaVersion !== FILTER_SOURCE_SCHEMA_VERSION) {
      await this.storage.set({ [FILTER_SOURCE_STORAGE_KEY]: normalized });
    }
    return normalized;
  }

  async write(state) {
    if (!isRecord(state) || state.schemaVersion !== FILTER_SOURCE_SCHEMA_VERSION || !Array.isArray(state.sources)) {
      throw new Error(`Refusing to write filter-source data without schema version ${FILTER_SOURCE_SCHEMA_VERSION}.`);
    }
    // Do not let a stale extension build overwrite state written by a newer version.
    const existingResult = await this.storage.get(FILTER_SOURCE_STORAGE_KEY);
    const existing = existingResult?.[FILTER_SOURCE_STORAGE_KEY];
    if (existing !== undefined && existing !== null && (!isRecord(existing) || ![1, 2, 3, FILTER_SOURCE_SCHEMA_VERSION].includes(existing.schemaVersion) || !Array.isArray(existing.sources))) {
      throw new Error('Filter-source data changed to an unsupported schema version; no data was overwritten.');
    }
    const normalized = sanitizeFilterSourceState(state);
    await this.storage.set({ [FILTER_SOURCE_STORAGE_KEY]: normalized });
    return normalized;
  }

  update(mutator) {
    const run = this.queue.then(async () => {
      const current = await this.read();
      const next = await mutator(structuredClone(current));
      return this.write(next ?? current);
    });
    this.queue = run.catch(() => {});
    return run;
  }
}
