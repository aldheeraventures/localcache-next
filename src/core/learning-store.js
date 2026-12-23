import { isValidHostname } from './state-store.js';
import { decodeBase64Url, encodeBase64Url, parseInstallCode } from './install-code.js';

export const LEARNING_KEY = 'localcache.next.learning.v1';
export const LEARNING_SCHEMA_VERSION = 2;
export const MAX_LEARNING_SITES = 50;
export const MAX_LEARNING_DAYS_PER_SITE = 30;
export const MAX_DAILY_NAVIGATIONS = 5_000;
export const LEARNING_RETENTION_DAYS = 30;
export const MAX_BEHAVIOR_SIGNALS_PER_DAY = 100;
export const AD_SIGNAL_KINDS = Object.freeze([
  'ad-marked-frame', 'ad-marked-container', 'known-ad-network-frame', 'user-reported-ad'
]);
export const WINDOW_SIGNAL_KIND = 'multiple-targets-one-click';
const AD_FEEDBACK = new Set(['unreviewed', 'confirmed-ad', 'not-ad']);
const WINDOW_FEEDBACK = new Set(['unreviewed', 'unwanted', 'intentional']);
const MAX_SIGNALS_PER_SITE = 4;

const SENSITIVE_HOST_LABELS = new Set([
  'account', 'accounts', 'auth', 'bank', 'banking', 'brokerage', 'checkout',
  'clinic', 'health', 'hospital', 'identity', 'insurance', 'kyc', 'medical',
  'payment', 'payments', 'pharmacy', 'signin', 'tax', 'wallet'
]);
const SENSITIVE_PATH_SEGMENT = /(?:^|[\/_-])(?:account|accounts|auth|checkout|identity|kyc|log[-_]?in|medical|oauth|pay|payment|payments|pharmacy|sign[-_]?in|tax|verify|verification|health|banking)(?:$|[\/_-])/i;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isValidLearningDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function localDayKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isSensitiveLearningHostname(hostname) {
  if (!isValidHostname(hostname)) return true;
  const labels = hostname.toLowerCase().split(/[.-]+/).filter(Boolean);
  return labels.some((label) => SENSITIVE_HOST_LABELS.has(label));
}

/**
 * Inspect a navigation URL transiently. Only the hostname is ever persisted;
 * sensitive path segments are used solely to skip the observation.
 */
export function shouldExcludeLearningUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!['http:', 'https:'].includes(url.protocol)) return true;
    if (isSensitiveLearningHostname(url.hostname)) return true;
    return SENSITIVE_PATH_SEGMENT.test(url.pathname);
  } catch {
    return true;
  }
}

function createDefaultSite(hostname, enabled = true) {
  return { hostname, enabled, dailyVisits: [], adSignals: [], windowSignals: [] };
}

export function createDefaultLearningState() {
  return {
    schemaVersion: LEARNING_SCHEMA_VERSION,
    enabled: false,
    autoEnroll: false,
    sites: [],
    lastMaintenanceDay: null,
    updatedAt: new Date().toISOString()
  };
}

function sanitizeDailyCounts(input, maxCount = MAX_BEHAVIOR_SIGNALS_PER_DAY) {
  if (!Array.isArray(input)) return [];
  const byDay = new Map();
  for (const item of input) {
    if (!isRecord(item) || !isValidLearningDay(item.day)
      || !Number.isSafeInteger(item.count) || item.count < 1 || item.count > maxCount) continue;
    byDay.set(item.day, Math.min(maxCount, (byDay.get(item.day) ?? 0) + item.count));
  }
  return [...byDay].sort(([a], [b]) => a.localeCompare(b))
    .slice(-MAX_LEARNING_DAYS_PER_SITE).map(([day, count]) => ({ day, count }));
}

/** Strict v0.7.0 learning schema sanitizer used only for safe migration. */
function isStrictLegacyLearningStateV1(input) {
  const rootKeys = ['schemaVersion', 'enabled', 'sites', 'lastMaintenanceDay', 'updatedAt'];
  if (!isRecord(input) || input.schemaVersion !== 1 || typeof input.enabled !== 'boolean'
    || !Array.isArray(input.sites) || input.sites.length > MAX_LEARNING_SITES
    || !rootKeys.every((key) => Object.hasOwn(input, key))
    || Object.keys(input).some((key) => !rootKeys.includes(key))
    || !(input.lastMaintenanceDay === null || isValidLearningDay(input.lastMaintenanceDay))
    || typeof input.updatedAt !== 'string' || !Number.isFinite(Date.parse(input.updatedAt))) return false;
  const seenHosts = new Set();
  for (const site of input.sites) {
    const siteKeys = ['hostname', 'enabled', 'dailyVisits'];
    if (!isRecord(site) || Object.keys(site).some((key) => !siteKeys.includes(key))
      || !siteKeys.every((key) => Object.hasOwn(site, key)) || typeof site.hostname !== 'string'
      || site.hostname !== site.hostname.toLowerCase() || !isValidHostname(site.hostname)
      || isSensitiveLearningHostname(site.hostname) || seenHosts.has(site.hostname)
      || typeof site.enabled !== 'boolean' || !Array.isArray(site.dailyVisits)
      || site.dailyVisits.length > MAX_LEARNING_DAYS_PER_SITE) return false;
    seenHosts.add(site.hostname);
    const seenDays = new Set();
    for (const item of site.dailyVisits) {
      if (!isRecord(item) || Object.keys(item).some((key) => !['day', 'count'].includes(key))
        || Object.keys(item).length !== 2 || !isValidLearningDay(item.day)
        || !Number.isSafeInteger(item.count) || item.count < 1 || item.count > MAX_DAILY_NAVIGATIONS
        || seenDays.has(item.day)) return false;
      seenDays.add(item.day);
    }
  }
  return true;
}

export function sanitizeLegacyLearningStateV1(input) {
  const defaults = {
    schemaVersion: 1, enabled: false, sites: [], lastMaintenanceDay: null,
    updatedAt: new Date().toISOString()
  };
  if (!isRecord(input) || input.schemaVersion !== 1) return defaults;
  const allowed = ['schemaVersion', 'enabled', 'sites', 'lastMaintenanceDay', 'updatedAt'];
  if (Object.keys(input).some((key) => !allowed.includes(key))) return defaults;
  const sites = [];
  const seen = new Set();
  if (Array.isArray(input.sites)) {
    for (const candidate of input.sites) {
      if (!isRecord(candidate) || Object.keys(candidate).some((key) => !['hostname', 'enabled', 'dailyVisits'].includes(key))
        || typeof candidate.hostname !== 'string') continue;
      const hostname = candidate.hostname.toLowerCase();
      if (!isValidHostname(hostname) || isSensitiveLearningHostname(hostname) || seen.has(hostname)) continue;
      if (sites.length >= MAX_LEARNING_SITES) break;
      seen.add(hostname);
      const dailyVisits = sanitizeDailyCounts(candidate.dailyVisits, MAX_DAILY_NAVIGATIONS);
      sites.push({ hostname, enabled: candidate.enabled === true, dailyVisits: dailyVisits.slice(-MAX_LEARNING_DAYS_PER_SITE) });
    }
  }
  return {
    schemaVersion: 1,
    enabled: input.enabled === true,
    sites,
    lastMaintenanceDay: isValidLearningDay(input.lastMaintenanceDay) ? input.lastMaintenanceDay : null,
    updatedAt: typeof input.updatedAt === 'string' && Number.isFinite(Date.parse(input.updatedAt))
      ? input.updatedAt : defaults.updatedAt
  };
}

function sanitizeAdSignals(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const result = [];
  for (const item of input) {
    if (!isRecord(item) || !AD_SIGNAL_KINDS.includes(item.kind) || seen.has(item.kind)) continue;
    if (Object.keys(item).some((key) => !['kind', 'dailyObservations', 'feedback'].includes(key))) continue;
    seen.add(item.kind);
    result.push({
      kind: item.kind,
      dailyObservations: sanitizeDailyCounts(item.dailyObservations),
      feedback: AD_FEEDBACK.has(item.feedback) ? item.feedback : 'unreviewed'
    });
    if (result.length >= MAX_SIGNALS_PER_SITE) break;
  }
  return result;
}

function sanitizeWindowSignals(input) {
  if (!Array.isArray(input)) return [];
  const item = input.find((candidate) => isRecord(candidate) && candidate.kind === WINDOW_SIGNAL_KIND);
  if (!item || Object.keys(item).some((key) => !['kind', 'dailyObservations', 'maxTargets', 'feedback'].includes(key))) return [];
  return [{
    kind: WINDOW_SIGNAL_KIND,
    dailyObservations: sanitizeDailyCounts(item.dailyObservations),
    maxTargets: Number.isSafeInteger(item.maxTargets) ? Math.max(2, Math.min(10, item.maxTargets)) : 2,
    feedback: WINDOW_FEEDBACK.has(item.feedback) ? item.feedback : 'unreviewed'
  }];
}

export function sanitizeLearningState(input) {
  const defaults = createDefaultLearningState();
  if (!isRecord(input)) return defaults;

  // v0.7.0 learning profiles are migrated in memory and re-encrypted on read.
  if (input.schemaVersion === 1) {
    const legacy = sanitizeLegacyLearningStateV1(input);
    return {
      ...defaults,
      enabled: legacy.enabled,
      sites: legacy.sites.map((site) => ({ ...site, adSignals: [], windowSignals: [] })),
      lastMaintenanceDay: legacy.lastMaintenanceDay,
      updatedAt: legacy.updatedAt
    };
  }
  if (input.schemaVersion !== LEARNING_SCHEMA_VERSION) return defaults;

  const sites = [];
  const seen = new Set();
  if (Array.isArray(input.sites)) {
    for (const candidate of input.sites) {
      if (!isRecord(candidate) || typeof candidate.hostname !== 'string') continue;
      const hostname = candidate.hostname.toLowerCase();
      if (!isValidHostname(hostname) || isSensitiveLearningHostname(hostname) || seen.has(hostname)) continue;
      if (sites.length >= MAX_LEARNING_SITES) break;
      seen.add(hostname);
      const dailyVisits = sanitizeDailyCounts(candidate.dailyVisits, MAX_DAILY_NAVIGATIONS);
      sites.push({
        hostname,
        enabled: candidate.enabled === true,
        dailyVisits,
        adSignals: sanitizeAdSignals(candidate.adSignals),
        windowSignals: sanitizeWindowSignals(candidate.windowSignals)
      });
    }
  }
  return {
    schemaVersion: LEARNING_SCHEMA_VERSION,
    enabled: input.enabled === true,
    autoEnroll: input.autoEnroll === true,
    sites,
    lastMaintenanceDay: isValidLearningDay(input.lastMaintenanceDay) ? input.lastMaintenanceDay : null,
    updatedAt: typeof input.updatedAt === 'string' && Number.isFinite(Date.parse(input.updatedAt))
      ? input.updatedAt : defaults.updatedAt
  };
}

const LEARNING_VAULT_FORMAT = 'localcache-next-learning-vault';
const LEARNING_VAULT_VERSION = 1;
const MAX_LEARNING_PLAINTEXT_BYTES = 512 * 1024;
const MAX_LEARNING_ENVELOPE_BYTES = 768 * 1024;

async function deriveLearningKey(installCode, salt, cryptoProvider) {
  const secret = parseInstallCode(installCode);
  const material = await cryptoProvider.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return cryptoProvider.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt,
    info: new TextEncoder().encode('LocalCache Next encrypted local learning store v1')
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

function learningVaultHeader(salt, nonce) {
  return {
    format: LEARNING_VAULT_FORMAT,
    version: LEARNING_VAULT_VERSION,
    cipher: 'AES-256-GCM',
    kdf: 'HKDF-SHA-256',
    salt: encodeBase64Url(salt),
    nonce: encodeBase64Url(nonce)
  };
}

function validateLearningVaultEnvelope(envelope) {
  const allowed = ['format', 'version', 'cipher', 'kdf', 'salt', 'nonce', 'ciphertext'];
  if (!isRecord(envelope) || Object.keys(envelope).some((key) => !allowed.includes(key))
    || allowed.some((key) => !(key in envelope))) {
    throw new Error('Stored LocalCache learning data is not a valid encrypted vault; existing data was left unchanged.');
  }
  if (envelope.format !== LEARNING_VAULT_FORMAT || envelope.version !== LEARNING_VAULT_VERSION
    || envelope.cipher !== 'AES-256-GCM' || envelope.kdf !== 'HKDF-SHA-256') {
    throw new Error('Stored LocalCache learning data uses an unsupported encrypted-vault format; existing data was left unchanged.');
  }
  const serialized = JSON.stringify(envelope);
  if (new TextEncoder().encode(serialized).length > MAX_LEARNING_ENVELOPE_BYTES) {
    throw new Error('Stored LocalCache learning data exceeds its size limit; existing data was left unchanged.');
  }
  const salt = decodeBase64Url(envelope.salt, 16);
  const nonce = decodeBase64Url(envelope.nonce, 12);
  const ciphertext = decodeBase64Url(envelope.ciphertext, MAX_LEARNING_PLAINTEXT_BYTES + 16);
  if (salt.length !== 16 || nonce.length !== 12 || ciphertext.length < 17) {
    throw new Error('Stored LocalCache learning data has invalid cryptographic parameters; existing data was left unchanged.');
  }
  return { salt, nonce, ciphertext };
}

export class LearningStore {
  constructor(storageArea, {
    getInstallCode,
    cryptoProvider = globalThis.crypto,
    now = () => new Date()
  } = {}) {
    if (!storageArea?.get || !storageArea?.set || typeof getInstallCode !== 'function') {
      throw new Error('LocalCache learning storage requires extension storage and an Install Code provider.');
    }
    if (!cryptoProvider?.subtle || !cryptoProvider?.getRandomValues) {
      throw new Error('Secure local learning encryption is unavailable in this browser.');
    }
    this.storage = storageArea;
    this.getInstallCode = getInstallCode;
    this.cryptoProvider = cryptoProvider;
    this.now = now;
    this.updateQueue = Promise.resolve();
  }

  async resolveInstallCode(installCode) {
    const code = installCode ?? await this.getInstallCode();
    parseInstallCode(code);
    return code;
  }

  async read({ installCode } = {}) {
    const result = await this.storage.get(LEARNING_KEY);
    const stored = result?.[LEARNING_KEY];
    const code = await this.resolveInstallCode(installCode);
    if (!stored) {
      const fresh = createDefaultLearningState();
      await this.write(fresh, { installCode: code });
      return fresh;
    }
    const { salt, nonce, ciphertext } = validateLearningVaultEnvelope(stored);
    const key = await deriveLearningKey(code, salt, this.cryptoProvider);
    const header = {
      format: stored.format, version: stored.version, cipher: stored.cipher,
      kdf: stored.kdf, salt: stored.salt, nonce: stored.nonce
    };
    let plaintext;
    try {
      plaintext = await this.cryptoProvider.subtle.decrypt({
        name: 'AES-GCM', iv: nonce,
        additionalData: new TextEncoder().encode(JSON.stringify(header)), tagLength: 128
      }, key, ciphertext);
    } catch {
      throw new Error('LocalCache could not unlock its encrypted learning data with this Install Code. Data was left unchanged.');
    }
    if (plaintext.byteLength > MAX_LEARNING_PLAINTEXT_BYTES) {
      throw new Error('Decrypted LocalCache learning data exceeds its size limit; data was left unchanged.');
    }
    let decoded;
    try { decoded = JSON.parse(new TextDecoder().decode(plaintext)); }
    catch { throw new Error('Encrypted LocalCache learning data is not valid JSON; data was left unchanged.'); }
    if (isRecord(decoded) && Number.isInteger(decoded.schemaVersion) && decoded.schemaVersion > LEARNING_SCHEMA_VERSION) {
      throw new Error(`Stored LocalCache learning data uses a newer schema (${decoded.schemaVersion}); refusing to overwrite it.`);
    }
    if (isRecord(decoded) && decoded.schemaVersion === 1) {
      // v0.7.0 stored a v1 learning payload in this same encrypted vault.
      // Migrate only after authenticating/decrypting it with the active Install Code,
      // then immediately re-seal the v2 representation before returning it to callers.
      if (!isStrictLegacyLearningStateV1(decoded)) {
        throw new Error('Stored LocalCache v0.7 learning data is malformed; data was left unchanged.');
      }
      const legacy = sanitizeLegacyLearningStateV1(decoded);
      const migrated = sanitizeLearningState(legacy);
      return this.write(migrated, { installCode: code });
    }
    if (!isRecord(decoded) || decoded.schemaVersion !== LEARNING_SCHEMA_VERSION) {
      throw new Error('Stored LocalCache learning data uses an unsupported schema version; data was left unchanged.');
    }
    const sanitized = sanitizeLearningState(decoded);
    if (JSON.stringify(sanitized) !== JSON.stringify(decoded)) {
      return this.write(sanitized, { installCode: code });
    }
    return sanitized;
  }

  async write(state, { installCode } = {}) {
    const code = await this.resolveInstallCode(installCode);
    const normalized = sanitizeLearningState({ ...state, schemaVersion: LEARNING_SCHEMA_VERSION });
    const next = { ...normalized, updatedAt: this.now().toISOString() };
    const plaintext = new TextEncoder().encode(JSON.stringify(next));
    if (plaintext.byteLength > MAX_LEARNING_PLAINTEXT_BYTES) {
      throw new Error('LocalCache learning data exceeds its 512 KB storage limit.');
    }
    const salt = this.cryptoProvider.getRandomValues(new Uint8Array(16));
    const nonce = this.cryptoProvider.getRandomValues(new Uint8Array(12));
    const header = learningVaultHeader(salt, nonce);
    const key = await deriveLearningKey(code, salt, this.cryptoProvider);
    const ciphertext = await this.cryptoProvider.subtle.encrypt({
      name: 'AES-GCM', iv: nonce,
      additionalData: new TextEncoder().encode(JSON.stringify(header)), tagLength: 128
    }, key, plaintext);
    const envelope = { ...header, ciphertext: encodeBase64Url(new Uint8Array(ciphertext)) };
    if (new TextEncoder().encode(JSON.stringify(envelope)).byteLength > MAX_LEARNING_ENVELOPE_BYTES) {
      throw new Error('Encrypted LocalCache learning data exceeds its storage limit.');
    }
    await this.storage.set({ [LEARNING_KEY]: envelope });
    return next;
  }

  update(mutator, options = {}) {
    const run = this.updateQueue.then(async () => {
      const current = await this.read(options);
      const candidate = await mutator(structuredClone(current));
      return candidate === null ? current : this.write(candidate ?? current, options);
    });
    this.updateQueue = run.catch(() => {});
    return run;
  }

  async setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Learning enabled state must be a boolean.');
    return this.update((state) => {
      if (state.enabled === enabled) return null;
      state.enabled = enabled;
      return state;
    });
  }

  async setAutoEnroll(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Automatic website enrollment state must be a boolean.');
    return this.update((state) => {
      if (state.autoEnroll === enabled) return null;
      state.autoEnroll = enabled;
      return state;
    });
  }

  async setSiteEnabled(hostname, enabled) {
    const normalized = typeof hostname === 'string' ? hostname.toLowerCase() : '';
    if (!isValidHostname(normalized)) throw new Error('A valid website hostname is required.');
    if (typeof enabled !== 'boolean') throw new Error('Site learning state must be a boolean.');
    if (enabled && isSensitiveLearningHostname(normalized)) {
      throw new Error('LocalCache excludes sensitive-looking websites from learning by default.');
    }
    return this.update((state) => {
      const existing = state.sites.find((site) => site.hostname === normalized);
      if (existing) {
        if (existing.enabled === enabled) return null;
        existing.enabled = enabled;
        return state;
      }
      if (!enabled) return null;
      if (state.sites.length >= MAX_LEARNING_SITES) throw new Error(`LocalCache can learn from up to ${MAX_LEARNING_SITES} websites.`);
      state.sites.push({ hostname: normalized, enabled: true, dailyVisits: [] });
      state.sites.sort((a, b) => a.hostname.localeCompare(b.hostname));
      return state;
    });
  }

  async removeSite(hostname) {
    const normalized = typeof hostname === 'string' ? hostname.toLowerCase() : '';
    if (!isValidHostname(normalized)) throw new Error('A valid website hostname is required.');
    return this.update((state) => {
      const sites = state.sites.filter((site) => site.hostname !== normalized);
      if (sites.length === state.sites.length) return null;
      state.sites = sites;
      return state;
    });
  }

  async recordNavigation({ hostname, day }) {
    const normalized = typeof hostname === 'string' ? hostname.toLowerCase() : '';
    if (!isValidHostname(normalized) || isSensitiveLearningHostname(normalized) || !isValidLearningDay(day)) return false;
    let recorded = false;
    await this.update((state) => {
      if (!state.enabled) return null;
      const site = state.sites.find((item) => item.hostname === normalized && item.enabled);
      if (!site) return null;
      const bucket = site.dailyVisits.find((item) => item.day === day);
      if (bucket) {
        if (bucket.count >= MAX_DAILY_NAVIGATIONS) return null;
        bucket.count += 1;
      } else {
        site.dailyVisits.push({ day, count: 1 });
        site.dailyVisits.sort((a, b) => a.day.localeCompare(b.day));
        site.dailyVisits = site.dailyVisits.slice(-MAX_LEARNING_DAYS_PER_SITE);
      }
      recorded = true;
      return state;
    });
    return recorded;
  }

  async recordAdHint({ hostname, kind, day }) {
    const normalized = typeof hostname === 'string' ? hostname.toLowerCase() : '';
    if (!isValidHostname(normalized) || isSensitiveLearningHostname(normalized)
      || !AD_SIGNAL_KINDS.includes(kind) || !isValidLearningDay(day)) return false;
    let recorded = false;
    await this.update((state) => {
      if (!state.enabled) return null;
      const site = state.sites.find((item) => item.hostname === normalized && item.enabled);
      if (!site) return null;
      let signal = site.adSignals.find((item) => item.kind === kind);
      if (!signal) {
        if (site.adSignals.length >= MAX_SIGNALS_PER_SITE) return null;
        signal = { kind, dailyObservations: [], feedback: 'unreviewed' };
        site.adSignals.push(signal);
      }
      const bucket = signal.dailyObservations.find((item) => item.day === day);
      if (bucket) {
        if (bucket.count >= MAX_BEHAVIOR_SIGNALS_PER_DAY) return null;
        bucket.count += 1;
      } else {
        signal.dailyObservations.push({ day, count: 1 });
        signal.dailyObservations.sort((a, b) => a.day.localeCompare(b.day));
        signal.dailyObservations = signal.dailyObservations.slice(-MAX_LEARNING_DAYS_PER_SITE);
      }
      recorded = true;
      return state;
    });
    return recorded;
  }

  async recordWindowObservation({ hostname, targetCount, day }) {
    const normalized = typeof hostname === 'string' ? hostname.toLowerCase() : '';
    if (!isValidHostname(normalized) || isSensitiveLearningHostname(normalized)
      || !Number.isSafeInteger(targetCount) || targetCount < 2 || targetCount > 10
      || !isValidLearningDay(day)) return false;
    let recorded = false;
    await this.update((state) => {
      if (!state.enabled) return null;
      const site = state.sites.find((item) => item.hostname === normalized && item.enabled);
      if (!site) return null;
      let signal = site.windowSignals.find((item) => item.kind === WINDOW_SIGNAL_KIND);
      if (!signal) {
        signal = {
          kind: WINDOW_SIGNAL_KIND, dailyObservations: [], maxTargets: targetCount, feedback: 'unreviewed'
        };
        site.windowSignals.push(signal);
      }
      const bucket = signal.dailyObservations.find((item) => item.day === day);
      if (bucket) {
        if (bucket.count >= MAX_BEHAVIOR_SIGNALS_PER_DAY) return null;
        bucket.count += 1;
      } else {
        signal.dailyObservations.push({ day, count: 1 });
        signal.dailyObservations.sort((a, b) => a.day.localeCompare(b.day));
        signal.dailyObservations = signal.dailyObservations.slice(-MAX_LEARNING_DAYS_PER_SITE);
      }
      signal.maxTargets = Math.max(signal.maxTargets, targetCount);
      recorded = true;
      return state;
    });
    return recorded;
  }

  async setSignalFeedback({ hostname, signalType, kind, feedback }) {
    const normalized = typeof hostname === 'string' ? hostname.toLowerCase() : '';
    const valid = signalType === 'ad'
      ? AD_SIGNAL_KINDS.includes(kind) && ['confirmed-ad', 'not-ad'].includes(feedback)
      : signalType === 'window'
        ? kind === WINDOW_SIGNAL_KIND && ['unwanted', 'intentional'].includes(feedback)
        : false;
    if (!isValidHostname(normalized) || !valid) throw new Error('The learning feedback selection is invalid.');
    return this.update((state) => {
      const site = state.sites.find((item) => item.hostname === normalized);
      if (!site) throw new Error('This website is not enrolled in LocalCache learning.');
      const signals = signalType === 'ad' ? site.adSignals : site.windowSignals;
      const signal = signals.find((item) => item.kind === kind);
      if (!signal) throw new Error('This learning candidate is no longer available.');
      if (signal.feedback === feedback) return null;
      signal.feedback = feedback;
      return state;
    });
  }

  async runDailyMaintenance(date = this.now()) {
    const today = localDayKey(date);
    return this.update((state) => {
      if (state.lastMaintenanceDay === today) return null;
      const cutoff = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      cutoff.setDate(cutoff.getDate() - (LEARNING_RETENTION_DAYS - 1));
      const cutoffKey = localDayKey(cutoff);
      for (const site of state.sites) {
        site.dailyVisits = site.dailyVisits.filter((item) => item.day >= cutoffKey && item.day <= today);
        for (const signal of site.adSignals) {
          signal.dailyObservations = signal.dailyObservations.filter((item) => item.day >= cutoffKey && item.day <= today);
        }
        for (const signal of site.windowSignals) {
          signal.dailyObservations = signal.dailyObservations.filter((item) => item.day >= cutoffKey && item.day <= today);
        }
        site.adSignals = site.adSignals.filter((signal) => signal.dailyObservations.length > 0 || signal.feedback !== 'unreviewed');
        site.windowSignals = site.windowSignals.filter((signal) => signal.dailyObservations.length > 0 || signal.feedback !== 'unreviewed');
      }
      state.lastMaintenanceDay = today;
      return state;
    });
  }

  async clear() {
    return this.write(createDefaultLearningState());
  }
}
