import {
  createDefaultState,
  MAX_ACTIVITY_ITEMS,
  MAX_POPUP_DOMAIN_RULES,
  MAX_PROTECTED_SITES,
  MAX_SITE_BYPASS_RULES,
  STATE_KEY,
  STATE_SCHEMA_VERSION
} from '../shared/constants.js';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isValidHostname(value) {
  if (typeof value !== 'string' || !value || value.length > 253 || /[\s/:?#@*]/.test(value)) return false;
  try {
    const hostname = new URL(`http://${value}`).hostname;
    return hostname === value.toLowerCase() && hostname.length > 0;
  } catch { return false; }
}

export function sanitizeStoredState(stored) {
  const defaults = createDefaultState();
  if (!isRecord(stored) || stored.schemaVersion !== STATE_SCHEMA_VERSION) return defaults;

  const siteOverrides = {};
  if (isRecord(stored.siteOverrides)) {
    for (const [hostname, enabled] of Object.entries(stored.siteOverrides).sort(([a], [b]) => a.localeCompare(b))) {
      if (Object.keys(siteOverrides).length >= MAX_SITE_BYPASS_RULES) break;
      if (isValidHostname(hostname) && enabled === false) siteOverrides[hostname] = false;
    }
  }

  const protectedSites = [];
  if (Array.isArray(stored.protectedSites)) {
    for (const hostname of stored.protectedSites) {
      if (protectedSites.length >= MAX_PROTECTED_SITES) break;
      if (isValidHostname(hostname) && !protectedSites.includes(hostname.toLowerCase())) protectedSites.push(hostname.toLowerCase());
    }
  }

  const savedPreferences = isRecord(stored.preferences) ? stored.preferences : {};
  const sanitizePopupDomains = (value) => {
    if (!Array.isArray(value)) return [];
    const unique = [];
    for (const hostname of value) {
      if (unique.length >= MAX_POPUP_DOMAIN_RULES) break;
      const normalizedHostname = typeof hostname === 'string' ? hostname.toLowerCase().replace(/\.$/, '') : '';
      if (isValidHostname(hostname) && normalizedHostname && !unique.includes(normalizedHostname)) unique.push(normalizedHostname);
    }
    return unique.sort((a, b) => a.localeCompare(b));
  };
  const preferences = {
    popupProtectionMode: ['off', 'observe', 'enforce'].includes(savedPreferences.popupProtectionMode)
      ? savedPreferences.popupProtectionMode : defaults.preferences.popupProtectionMode,
    popupBlockedDomains: sanitizePopupDomains(savedPreferences.popupBlockedDomains),
    popupAllowedDomains: sanitizePopupDomains(savedPreferences.popupAllowedDomains),
    protectionScope: ['selected-sites', 'all-sites'].includes(savedPreferences.protectionScope)
      ? savedPreferences.protectionScope : defaults.preferences.protectionScope,
    adAndTrackerProtection: typeof savedPreferences.adAndTrackerProtection === 'boolean'
      ? savedPreferences.adAndTrackerProtection : defaults.preferences.adAndTrackerProtection,
    cryptominerProtection: typeof savedPreferences.cryptominerProtection === 'boolean'
      ? savedPreferences.cryptominerProtection : defaults.preferences.cryptominerProtection,
    smartCache: typeof savedPreferences.smartCache === 'boolean'
      ? savedPreferences.smartCache : defaults.preferences.smartCache,
    optimizationMode: ['automatic', 'balanced', 'force', 'compatibility'].includes(savedPreferences.optimizationMode)
      ? savedPreferences.optimizationMode : defaults.preferences.optimizationMode
  };

  const activity = Array.isArray(stored.activity)
    ? stored.activity.filter((item) => isRecord(item) && typeof item.message === 'string')
      .slice(0, MAX_ACTIVITY_ITEMS)
      .map((item) => ({
        id: typeof item.id === 'string' ? item.id.slice(0, 80) : crypto.randomUUID(),
        timestamp: Number.isFinite(item.timestamp) ? item.timestamp : Date.now(),
        kind: typeof item.kind === 'string' ? item.kind.slice(0, 40) : 'notice',
        message: item.message.slice(0, 240),
        hostname: isValidHostname(item.hostname) ? item.hostname : null
      }))
    : [];

  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    globalEnabled: typeof stored.globalEnabled === 'boolean' ? stored.globalEnabled : defaults.globalEnabled,
    siteOverrides,
    protectedSites,
    preferences,
    activity,
    updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : defaults.updatedAt
  };
}

function migrateLegacyState(stored) {
  const savedPreferences = isRecord(stored?.preferences) ? stored.preferences : {};
  // v0.4 and earlier required broad website access. Preserve an already-enabled
  // user's effective all-site choice; fresh installs start with selected-sites.
  const protectionWasConfigured = savedPreferences.adAndTrackerProtection === true
    || savedPreferences.cryptominerProtection === true;
  return {
    ...stored,
    schemaVersion: STATE_SCHEMA_VERSION,
    protectedSites: [],
    preferences: {
      ...savedPreferences,
      protectionScope: protectionWasConfigured ? 'all-sites' : 'selected-sites'
    }
  };
}

export class StateStore {
  constructor(storageArea) {
    this.storage = storageArea;
    this.updateQueue = Promise.resolve();
  }

  async read() {
    const result = await this.storage.get(STATE_KEY);
    const stored = result?.[STATE_KEY];
    if (!stored) {
      const fresh = createDefaultState();
      await this.write(fresh);
      return fresh;
    }
    if (isRecord(stored) && Number.isInteger(stored.schemaVersion) && stored.schemaVersion > STATE_SCHEMA_VERSION) {
      throw new Error(`Stored LocalCache settings use a newer schema (${stored.schemaVersion}); refusing to overwrite them.`);
    }
    if (!isRecord(stored) || ![1, 2, STATE_SCHEMA_VERSION].includes(stored.schemaVersion)) {
      throw new Error('Stored LocalCache settings use an unsupported schema version; data was left unchanged.');
    }
    const migrated = stored.schemaVersion === STATE_SCHEMA_VERSION ? stored : migrateLegacyState(stored);
    const sanitized = sanitizeStoredState(migrated);
    if (stored.schemaVersion !== STATE_SCHEMA_VERSION) return this.write(sanitized);
    return sanitized;
  }

  async write(state) {
    const normalized = sanitizeStoredState({ ...state, schemaVersion: STATE_SCHEMA_VERSION });
    const next = {
      ...normalized,
      schemaVersion: STATE_SCHEMA_VERSION,
      updatedAt: new Date().toISOString()
    };
    await this.storage.set({ [STATE_KEY]: next });
    return next;
  }

  update(mutator) {
    const run = this.updateQueue.then(async () => {
      const current = await this.read();
      const candidate = await mutator(structuredClone(current));
      return this.write(candidate ?? current);
    });
    this.updateQueue = run.catch(() => {});
    return run;
  }

  async appendActivity(item) {
    return this.update((state) => {
      state.activity.unshift({
        id: item.id ?? crypto.randomUUID(),
        timestamp: item.timestamp ?? Date.now(),
        kind: String(item.kind ?? 'notice').slice(0, 40),
        message: String(item.message ?? '').slice(0, 240),
        hostname: item.hostname ? String(item.hostname).slice(0, 253) : null
      });
      state.activity = state.activity.slice(0, MAX_ACTIVITY_ITEMS);
      return state;
    });
  }
}
