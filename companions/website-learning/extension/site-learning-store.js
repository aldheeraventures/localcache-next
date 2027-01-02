export const STORAGE_KEY = 'localcacheWebsiteLearningV1';
export const MAX_SITES = 40;
export const MAX_OBSERVATIONS_PER_SITE = 25;
export const MAX_NOTE_LENGTH = 240;
export const OBSERVATION_KINDS = Object.freeze(['layout', 'script', 'resource', 'slow', 'other']);
function cleanText(value, limit) {
  return String(value ?? '').replace(/[\\u0000-\\u001f\\u007f]/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, limit);
}
function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}
export function normalizeHostname(value) {
  const hostname = cleanText(value, 253).toLowerCase().replace(/\\.$/, '');
  if (!hostname || hostname.includes('/') || hostname.includes('@') || hostname.includes(':')) return '';
  if (hostname.length > 253 || !/^[a-z0-9.-]+$/.test(hostname)) return '';
  if (hostname.startsWith('.') || hostname.endsWith('.') || hostname.includes('..')) return '';
  if (hostname.split('.').some((label) => !label || label.length > 63 || label.startsWith('-') || label.endsWith('-'))) return '';
  return hostname;
}
function validTimestamp(value, fallback) {
  const timestamp = typeof value === 'string' ? value : '';
  return timestamp && Number.isFinite(Date.parse(timestamp)) ? timestamp : new Date(fallback).toISOString();
}
export function sanitizeState(raw, now = Date.now()) {
  const sites = {};
  const source = raw && raw.schemaVersion === 1 && raw.sites && typeof raw.sites === 'object' ? raw.sites : {};
  for (const [candidate, value] of Object.entries(source).slice(0, MAX_SITES)) {
    const hostname = normalizeHostname(candidate);
    if (!hostname || !value || typeof value !== 'object') continue;
    const observations = Array.isArray(value.observations) ? value.observations : [];
    sites[hostname] = {
      hostname, learningEnabled: value.learningEnabled === true,
      createdAt: validTimestamp(value.createdAt, now), updatedAt: validTimestamp(value.updatedAt, now),
      observations: observations.slice(-MAX_OBSERVATIONS_PER_SITE).flatMap((entry) => {
        if (!entry || typeof entry !== 'object' || !OBSERVATION_KINDS.includes(entry.kind)) return [];
        const note = cleanText(entry.note, MAX_NOTE_LENGTH);
        if (!note) return [];
        const id = cleanText(entry.id, 80);
        return [{ id: id || `legacy-${Object.keys(sites).length}-${Date.parse(entry.createdAt) || now}`, kind: entry.kind, note, createdAt: validTimestamp(entry.createdAt, now) }];
      })
    };
  }
  return { schemaVersion: 1, sites };
}
export class SiteLearningStore {
  constructor(storage, options = {}) {
    if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') throw new TypeError('A browser storage.local-compatible adapter is required.');
    this.storage = storage; this.now = options.now || (() => Date.now());
    this.makeId = options.makeId || (() => globalThis.crypto.randomUUID());
  }
  async read() { const result = await this.storage.get(STORAGE_KEY); return sanitizeState(result?.[STORAGE_KEY], this.now()); }
  async write(state) { const safe = sanitizeState(state, this.now()); await this.storage.set({ [STORAGE_KEY]: safe }); return safe; }
  async setLearningEnabled(hostnameValue, enabled) {
    const hostname = normalizeHostname(hostnameValue);
    if (!hostname) throw new TypeError('Enter a valid website hostname.');
    if (typeof enabled !== 'boolean') throw new TypeError('Learning state must be true or false.');
    const state = await this.read();
    const existing = hasOwn(state.sites, hostname) ? state.sites[hostname] : undefined;
    if (!existing && Object.keys(state.sites).length >= MAX_SITES) throw new RangeError('The local site limit has been reached. Delete a site profile before adding another.');
    const now = new Date(this.now()).toISOString();
    state.sites[hostname] = existing || { hostname, learningEnabled: false, createdAt: now, updatedAt: now, observations: [] };
    state.sites[hostname].learningEnabled = enabled; state.sites[hostname].updatedAt = now;
    return this.write(state);
  }
  async addObservation(hostnameValue, kind, noteValue) {
    const hostname = normalizeHostname(hostnameValue); const note = cleanText(noteValue, MAX_NOTE_LENGTH);
    if (!hostname) throw new TypeError('Enter a valid website hostname.');
    if (!OBSERVATION_KINDS.includes(kind)) throw new TypeError('Choose a supported observation type.');
    if (!note) throw new TypeError('Write a short observation before saving.');
    const state = await this.read();
    const site = hasOwn(state.sites, hostname) ? state.sites[hostname] : undefined;
    if (!site || !site.learningEnabled) throw new Error('Enable local learning for this site before saving an observation.');
    if (site.observations.length >= MAX_OBSERVATIONS_PER_SITE) throw new RangeError('This site has reached its observation limit. Export or delete older observations first.');
    site.observations.push({ id: this.makeId(), kind, note, createdAt: new Date(this.now()).toISOString() });
    site.updatedAt = new Date(this.now()).toISOString(); return this.write(state);
  }
  async deleteSite(hostnameValue) {
    const hostname = normalizeHostname(hostnameValue);
    if (!hostname) throw new TypeError('Enter a valid website hostname.');
    const state = await this.read(); delete state.sites[hostname]; return this.write(state);
  }
  async clearAll() { await this.storage.remove(STORAGE_KEY); return { schemaVersion: 1, sites: {} }; }
  async exportJson() { return JSON.stringify(await this.read(), null, 2); }
}
