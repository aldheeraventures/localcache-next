import { localDayKey, isSensitiveLearningHostname } from './learning-store.js';

export const SITE_INSIGHTS_STORAGE_KEY = 'localcache.next.siteInsights.v1';
export const SITE_INSIGHTS_SCHEMA_VERSION = 1;
export const MAX_SITE_INSIGHTS_SITES = 50;
export const MAX_SITE_INSIGHTS_DAYS = 14;
export const MAX_SITE_INSIGHTS_TECHNOLOGIES = 12;

const METRIC_LIMITS = Object.freeze({
  ttfbMs: 600_000,
  fcpMs: 600_000,
  lcpMs: 600_000,
  inpMs: 600_000,
  cls: 10,
  domContentLoadedMs: 600_000,
  loadMs: 600_000
});

const COUNT_LIMITS = Object.freeze({
  resources: 10_000,
  scriptResources: 10_000,
  stylesheetResources: 10_000,
  imageResources: 10_000,
  fontResources: 10_000,
  fetchResources: 10_000,
  otherResources: 10_000,
  transferBytes: 500_000_000,
  failedResources: 10_000,
  scriptErrors: 10_000,
  unhandledRejections: 10_000,
  longTasks: 10_000,
  longTaskDurationMs: 600_000
});

export const KNOWN_TECHNOLOGIES = Object.freeze([
  'react', 'vue', 'angular', 'nextjs', 'nuxt', 'svelte', 'gatsby', 'astro',
  'wordpress', 'shopify', 'drupal', 'magento', 'webflow', 'wix', 'squarespace',
  'laravel', 'django', 'rails', 'aspnet', 'jquery', 'bootstrap'
]);

const TECHNOLOGY_SET = new Set(KNOWN_TECHNOLOGIES);
const RESERVED_SUFFIXES = Object.freeze(['.localhost', '.local', '.internal', '.lan', '.home', '.home.arpa', '.test', '.example', '.invalid', '.arpa', '.corp', '.intranet', '.private', '.onion']);
const METRIC_KEYS = Object.keys(METRIC_LIMITS);
const COUNT_KEYS = Object.keys(COUNT_LIMITS);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isEligibleSiteInsightsHostname(value) {
  const hostname = normalizeHostname(value);
  if (!hostname || isSensitiveLearningHostname(hostname) || hostname === 'localhost' || !hostname.includes('.')
    || hostname.includes(':') || /^\d+(?:\.\d+){3}$/.test(hostname)) return false;
  return !RESERVED_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

function normalizeHostname(value) {
  if (typeof value !== 'string' || value.length > 253 || /[\s/:?#@*]/.test(value)) return null;
  try {
    const hostname = new URL(`http://${value}`).hostname.toLowerCase().replace(/\.$/, '');
    return hostname && hostname === value.toLowerCase().replace(/\.$/, '') ? hostname : null;
  } catch {
    return null;
  }
}

function boundedNumber(value, max, { integer = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return null;
  if (integer && !Number.isSafeInteger(value)) return null;
  return value;
}

function sanitizeMetrics(input, { allowNull = true } = {}) {
  if (!isRecord(input) || Object.keys(input).some((key) => !METRIC_KEYS.includes(key))) return null;
  const result = {};
  for (const [key, max] of Object.entries(METRIC_LIMITS)) {
    const value = input[key];
    if (value === null && allowNull) result[key] = null;
    else {
      const normalized = boundedNumber(value, max);
      if (normalized === null) return null;
      result[key] = normalized;
    }
  }
  return result;
}

function sanitizeCounts(input) {
  if (!isRecord(input) || Object.keys(input).some((key) => !COUNT_KEYS.includes(key))) return null;
  const result = {};
  for (const [key, max] of Object.entries(COUNT_LIMITS)) {
    const value = boundedNumber(input[key] ?? 0, max, { integer: true });
    if (value === null) return null;
    result[key] = value;
  }
  return result;
}

function sanitizeTechnologies(input) {
  if (!Array.isArray(input) || input.length > MAX_SITE_INSIGHTS_TECHNOLOGIES) return null;
  const values = [];
  for (const item of input) {
    if (typeof item !== 'string' || !TECHNOLOGY_SET.has(item) || values.includes(item)) return null;
    values.push(item);
  }
  return values;
}

function createEmptyDaily(day) {
  return {
    day,
    samples: 0,
    metrics: Object.fromEntries(METRIC_KEYS.map((key) => [key, null])),
    metricSamples: Object.fromEntries(METRIC_KEYS.map((key) => [key, 0])),
    counts: Object.fromEntries(COUNT_KEYS.map((key) => [key, 0])),
    technologies: []
  };
}

export function createDefaultSiteInsightsState() {
  return {
    schemaVersion: SITE_INSIGHTS_SCHEMA_VERSION,
    sites: [],
    updatedAt: new Date().toISOString()
  };
}

function sanitizeDailyRecord(input) {
  if (!isRecord(input)
    || Object.keys(input).some((key) => !['day', 'samples', 'metrics', 'metricSamples', 'counts', 'technologies'].includes(key))
    || !isValidDay(input.day)
    || !Number.isSafeInteger(input.samples) || input.samples < 1 || input.samples > 100_000) return null;

  const metrics = sanitizeMetrics(input.metrics);
  const counts = sanitizeCounts(input.counts);
  const technologies = sanitizeTechnologies(input.technologies);
  if (!metrics || !counts || !technologies || !isRecord(input.metricSamples)
    || Object.keys(input.metricSamples).some((key) => !METRIC_KEYS.includes(key))) return null;

  const metricSamples = {};
  for (const key of METRIC_KEYS) {
    const value = boundedNumber(input.metricSamples[key] ?? 0, 100_000, { integer: true });
    if (value === null || (metrics[key] === null && value !== 0) || (metrics[key] !== null && value < 1)) return null;
    metricSamples[key] = value;
  }

  return { day: input.day, samples: input.samples, metrics, metricSamples, counts, technologies };
}

export function sanitizeSiteInsightsState(input) {
  const defaults = createDefaultSiteInsightsState();
  if (!isRecord(input) || input.schemaVersion !== SITE_INSIGHTS_SCHEMA_VERSION
    || Object.keys(input).some((key) => !['schemaVersion', 'sites', 'updatedAt'].includes(key))
    || !Array.isArray(input.sites) || input.sites.length > MAX_SITE_INSIGHTS_SITES) return defaults;

  const sites = [];
  const seen = new Set();
  for (const candidate of input.sites) {
    if (!isRecord(candidate) || Object.keys(candidate).some((key) => !['hostname', 'days'].includes(key))
      || !Array.isArray(candidate.days) || candidate.days.length > MAX_SITE_INSIGHTS_DAYS) continue;
    const hostname = normalizeHostname(candidate.hostname);
    if (!isEligibleSiteInsightsHostname(hostname) || seen.has(hostname)) continue;
    seen.add(hostname);
    const days = candidate.days.map(sanitizeDailyRecord).filter(Boolean)
      .sort((a, b) => a.day.localeCompare(b.day)).slice(-MAX_SITE_INSIGHTS_DAYS);
    if (days.length) sites.push({ hostname, days });
  }
  return {
    schemaVersion: SITE_INSIGHTS_SCHEMA_VERSION,
    sites: sites.slice(0, MAX_SITE_INSIGHTS_SITES),
    updatedAt: typeof input.updatedAt === 'string' && Number.isFinite(Date.parse(input.updatedAt))
      ? input.updatedAt : defaults.updatedAt
  };
}

function addCounts(current, incoming) {
  return Object.fromEntries(COUNT_KEYS.map((key) => [
    key,
    Math.min(COUNT_LIMITS[key], current[key] + incoming[key])
  ]));
}

function mergeDailyRecord(current, snapshot) {
  const samples = Math.min(100_000, current.samples + 1);
  const metrics = {};
  const metricSamples = {};
  for (const key of METRIC_KEYS) {
    const incoming = snapshot.metrics[key];
    const priorSamples = current.metricSamples[key];
    if (incoming === null) {
      metrics[key] = current.metrics[key];
      metricSamples[key] = priorSamples;
    } else {
      const nextSamples = Math.min(100_000, priorSamples + 1);
      metrics[key] = priorSamples === 0
        ? incoming
        : ((current.metrics[key] * priorSamples) + incoming) / nextSamples;
      metricSamples[key] = nextSamples;
    }
  }
  return {
    day: current.day,
    samples,
    metrics,
    metricSamples,
    counts: addCounts(current.counts, snapshot.counts),
    technologies: [...new Set([...current.technologies, ...snapshot.technologies])].slice(0, MAX_SITE_INSIGHTS_TECHNOLOGIES)
  };
}

export function recordSiteInsightsSnapshot(input, { hostname, snapshot, now = Date.now() } = {}) {
  const host = normalizeHostname(hostname);
  if (!isEligibleSiteInsightsHostname(host)) throw new Error('This website is not eligible for LocalCache insights.');
  if (!Number.isFinite(now) || now < 0) throw new TypeError('A valid observation time is required.');
  if (!isRecord(snapshot) || Object.keys(snapshot).some((key) => !['metrics', 'counts', 'technologies'].includes(key))) {
    throw new TypeError('The LocalCache insights snapshot is invalid.');
  }
  const metrics = sanitizeMetrics(snapshot.metrics);
  const counts = sanitizeCounts(snapshot.counts);
  const technologies = sanitizeTechnologies(snapshot.technologies);
  if (!metrics || !counts || !technologies) throw new TypeError('The LocalCache insights snapshot is invalid.');

  const state = sanitizeSiteInsightsState(input);
  let site = state.sites.find((item) => item.hostname === host);
  if (!site) {
    site = { hostname: host, days: [] };
    if (state.sites.length >= MAX_SITE_INSIGHTS_SITES) state.sites.shift();
    state.sites.push(site);
  }

  const day = localDayKey(new Date(now));
  const current = site.days.find((item) => item.day === day);
  const normalizedSnapshot = { metrics, counts, technologies };
  if (current) {
    const merged = mergeDailyRecord(current, normalizedSnapshot);
    site.days = site.days.map((item) => item.day === day ? merged : item);
  } else {
    const fresh = createEmptyDaily(day);
    site.days.push(mergeDailyRecord(fresh, normalizedSnapshot));
  }
  site.days.sort((a, b) => a.day.localeCompare(b.day));
  site.days = site.days.slice(-MAX_SITE_INSIGHTS_DAYS);
  state.updatedAt = new Date(now).toISOString();
  return sanitizeSiteInsightsState(state);
}

export function summarizeSiteInsights(state, hostname = null) {
  const safe = sanitizeSiteInsightsState(state);
  const sites = hostname ? safe.sites.filter((site) => site.hostname === normalizeHostname(hostname)) : safe.sites;
  return sites.map((site) => {
    const latest = site.days.at(-1);
    return {
      hostname: site.hostname,
      daysObserved: site.days.length,
      totalSamples: site.days.reduce((sum, day) => sum + day.samples, 0),
      latest: latest ? structuredClone(latest) : null,
      trend: site.days.slice(-7).map((day) => ({
        day: day.day,
        samples: day.samples,
        metrics: structuredClone(day.metrics),
        counts: structuredClone(day.counts)
      }))
    };
  });
}

export class SiteInsightsStore {
  constructor(storageArea) {
    if (!storageArea?.get || !storageArea?.set || !storageArea?.remove) {
      throw new TypeError('A browser local storage area is required.');
    }
    this.storageArea = storageArea;
    this.queue = Promise.resolve();
  }

  async read() {
    const stored = await this.storageArea.get(SITE_INSIGHTS_STORAGE_KEY);
    return sanitizeSiteInsightsState(stored?.[SITE_INSIGHTS_STORAGE_KEY]);
  }

  record({ hostname, snapshot, now = Date.now() }) {
    const operation = this.queue.then(async () => {
      const current = await this.read();
      const next = recordSiteInsightsSnapshot(current, { hostname, snapshot, now });
      await this.storageArea.set({ [SITE_INSIGHTS_STORAGE_KEY]: next });
      return next;
    });
    this.queue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async clear() {
    const operation = this.queue.then(() => this.storageArea.remove(SITE_INSIGHTS_STORAGE_KEY));
    this.queue = operation.then(() => undefined, () => undefined);
    await operation;
    return createDefaultSiteInsightsState();
  }
}
