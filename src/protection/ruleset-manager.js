import {
  DYNAMIC_BUILTIN_RULE_ID_BASE,
  DYNAMIC_BUILTIN_RULE_ID_RANGE,
  DYNAMIC_BUILTIN_RULESET_STRIDE,
  MAX_PROTECTED_SITES,
  MAX_SITE_BYPASS_RULES,
  PROTECTION_RULESETS,
  SITE_BYPASS_PRIORITY,
  SITE_BYPASS_RULE_ID_BASE,
  SITE_BYPASS_RULE_ID_RANGE
} from '../shared/constants.js';
import { loadBuiltInRuleCatalog } from './filter-source-manager.js';
import { buildSafariDomainBypassRule, getNetworkBackendProfile } from '../platform/network-capabilities.js';

const MANAGED_BYPASS_START = SITE_BYPASS_RULE_ID_BASE;
const MANAGED_BYPASS_END = SITE_BYPASS_RULE_ID_BASE + SITE_BYPASS_RULE_ID_RANGE - 1;
const MANAGED_BUILTIN_START = DYNAMIC_BUILTIN_RULE_ID_BASE;
const MANAGED_BUILTIN_END = DYNAMIC_BUILTIN_RULE_ID_BASE + DYNAMIC_BUILTIN_RULE_ID_RANGE - 1;
let packagedCatalogPromise = null;

const RULESET_INDEX = Object.freeze({
  [PROTECTION_RULESETS.adsAndTrackers.id]: 0,
  [PROTECTION_RULESETS.cryptominers.id]: 1
});

export function isValidProtectionHostname(value) {
  if (typeof value !== 'string' || !value || value.length > 253 || /[\s/:?#@*]/.test(value)) return false;
  try {
    const url = new URL(`http://${value}`);
    return url.hostname === value.toLowerCase() && url.hostname.length > 0;
  } catch { return false; }
}

function hashHostname(hostname) {
  let hash = 2166136261;
  for (let index = 0; index < hostname.length; index += 1) {
    hash ^= hostname.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function getPausedHostnames(siteOverrides = {}) {
  if (!siteOverrides || typeof siteOverrides !== 'object' || Array.isArray(siteOverrides)) return [];
  return Object.entries(siteOverrides)
    .filter(([hostname, enabled]) => enabled === false && isValidProtectionHostname(hostname))
    .map(([hostname]) => hostname.toLowerCase())
    .sort()
    .slice(0, MAX_SITE_BYPASS_RULES);
}

export function getProtectedSiteDomains(state) {
  if (!Array.isArray(state?.protectedSites)) return [];
  return [...new Set(state.protectedSites.filter(isValidProtectionHostname).map((host) => host.toLowerCase()))]
    .sort()
    .slice(0, MAX_PROTECTED_SITES);
}

export function getDesiredRulesetIds(state) {
  if (!state?.globalEnabled || !state?.preferences) return [];
  const desired = [];
  if (state.preferences.adAndTrackerProtection === true) desired.push(PROTECTION_RULESETS.adsAndTrackers.id);
  if (state.preferences.cryptominerProtection === true) desired.push(PROTECTION_RULESETS.cryptominers.id);
  return desired;
}

export function buildSiteBypassRules(state, options = {}) {
  const hasAnyProtection = getDesiredRulesetIds(state).length > 0;
  if (!hasAnyProtection) return [];
  const protectedSites = getProtectedSiteDomains(state);
  const scope = state?.preferences?.protectionScope ?? 'all-sites';
  const paused = getPausedHostnames(state?.siteOverrides).filter((hostname) =>
    scope === 'all-sites' || protectedSites.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))
  );

  const usedIds = new Set();
  const rules = [];
  for (const hostname of paused) {
    let offset = hashHostname(hostname) % SITE_BYPASS_RULE_ID_RANGE;
    let attempts = 0;
    while (usedIds.has(offset) && attempts < SITE_BYPASS_RULE_ID_RANGE) {
      offset = (offset + 1) % SITE_BYPASS_RULE_ID_RANGE;
      attempts += 1;
    }
    if (attempts >= SITE_BYPASS_RULE_ID_RANGE) break;
    usedIds.add(offset);
    const rule = {
      id: SITE_BYPASS_RULE_ID_BASE + offset,
      priority: SITE_BYPASS_PRIORITY,
      action: { type: 'allowAllRequests' },
      condition: {
        requestDomains: [hostname],
        resourceTypes: ['main_frame']
      }
    };
    const adapted = options.target === 'safari' ? buildSafariDomainBypassRule(rule) : rule;
    if (adapted) rules.push(adapted);
  }
  return rules;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function rulesEqual(left, right) {
  return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
}

function calculateDynamicDiff(currentRules, desiredRules) {
  const currentById = new Map(currentRules.map((rule) => [rule.id, rule]));
  const desiredById = new Map(desiredRules.map((rule) => [rule.id, rule]));
  const removeRuleIds = [];
  const addRules = [];
  for (const [id, current] of currentById) {
    const desired = desiredById.get(id);
    if (!desired || !rulesEqual(current, desired)) removeRuleIds.push(id);
  }
  for (const [id, desired] of desiredById) {
    const current = currentById.get(id);
    if (!current || !rulesEqual(current, desired)) addRules.push(desired);
  }
  return { removeRuleIds, addRules };
}

function isManagedBypassRule(rule) {
  return Number.isInteger(rule?.id) && rule.id >= MANAGED_BYPASS_START && rule.id <= MANAGED_BYPASS_END;
}

function isManagedBuiltInRule(rule) {
  return Number.isInteger(rule?.id) && rule.id >= MANAGED_BUILTIN_START && rule.id <= MANAGED_BUILTIN_END;
}

async function syncDynamicRange(dnr, matcher, desiredRules) {
  const allDynamicRules = await dnr.getDynamicRules();
  const managedExisting = allDynamicRules.filter(matcher);
  const diff = calculateDynamicDiff(managedExisting, desiredRules);
  if (diff.removeRuleIds.length || diff.addRules.length) await dnr.updateDynamicRules(diff);
  return desiredRules.length;
}

async function syncStaticRulesets(dnr, desiredIds) {
  const managedIds = Object.values(PROTECTION_RULESETS).map((ruleset) => ruleset.id);
  const currentIds = await dnr.getEnabledRulesets();
  const currentManaged = currentIds.filter((id) => managedIds.includes(id));
  const enableRulesetIds = desiredIds.filter((id) => !currentManaged.includes(id));
  const disableRulesetIds = currentManaged.filter((id) => !desiredIds.includes(id));
  if (enableRulesetIds.length || disableRulesetIds.length) {
    await dnr.updateEnabledRulesets({ enableRulesetIds, disableRulesetIds });
  }
  return [...new Set([...currentManaged.filter((id) => !disableRulesetIds.includes(id)), ...enableRulesetIds])];
}

export async function getBuiltInCatalog(browserApi, options = {}) {
  if (Array.isArray(options.builtInRules)) return options.builtInRules;
  if (typeof browserApi?.runtime?.getURL !== 'function') return [];
  packagedCatalogPromise ??= loadBuiltInRuleCatalog(browserApi.runtime);
  return packagedCatalogPromise;
}

function isCatalogCompleteForRulesets(catalog, rulesetIds) {
  return rulesetIds.every((rulesetId) => {
    const expected = Object.values(PROTECTION_RULESETS).find((item) => item.id === rulesetId)?.ruleCount;
    return Number.isInteger(expected) && catalog.filter((entry) => entry.rulesetId === rulesetId).length === expected;
  });
}

export function buildScopedBuiltInRules(state, catalog, options = {}) {
  const activeDomains = getProtectedSiteDomains(state).filter((hostname) => state?.siteOverrides?.[hostname] !== false);
  if (!activeDomains.length || !state?.globalEnabled) return [];
  const pausedDomains = getPausedHostnames(state?.siteOverrides).filter((hostname) =>
    getProtectedSiteDomains(state).some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))
  );
  const output = [];
  for (const entry of catalog) {
    const rulesetIndex = RULESET_INDEX[entry.rulesetId];
    if (rulesetIndex === undefined) continue;
    const enabled = entry.rulesetId === PROTECTION_RULESETS.adsAndTrackers.id
      ? state?.preferences?.adAndTrackerProtection === true
      : state?.preferences?.cryptominerProtection === true;
    if (!enabled || !Number.isInteger(entry.rule?.id) || entry.rule.id >= DYNAMIC_BUILTIN_RULESET_STRIDE) continue;
    const conditionKey = options.scopeConditionKey ?? 'topDomains';
    const condition = { ...entry.rule.condition, [conditionKey]: activeDomains };
    if (pausedDomains.length) condition[options.excludedScopeConditionKey ?? 'excludedTopDomains'] = pausedDomains;
    output.push({
      ...entry.rule,
      id: DYNAMIC_BUILTIN_RULE_ID_BASE + rulesetIndex * DYNAMIC_BUILTIN_RULESET_STRIDE + entry.rule.id,
      condition
    });
  }
  return output;
}

export async function syncProtectionRules(browserApi, state, options = {}) {
  const profile = options.profile ?? await getNetworkBackendProfile(browserApi, options);
  const dnr = browserApi?.declarativeNetRequest;
  if (!profile.supported) {
    return {
      supported: false,
      synchronized: false,
      activeCategories: { adsAndTrackers: false, cryptominers: false },
      configuredCategories: {
        adsAndTrackers: state?.preferences?.adAndTrackerProtection === true,
        cryptominers: state?.preferences?.cryptominerProtection === true
      },
      error: profile.error,
      backend: profile.backend,
      target: profile.target
    };
  }

  const configuredRulesetIds = getDesiredRulesetIds(state);
  const scope = state?.preferences?.protectionScope === 'all-sites' ? 'all-sites' : 'selected-sites';
  const hasSites = getProtectedSiteDomains(state).length > 0;
  let enabledRulesets = [];
  let scopedRules = [];
  const desiredBypassRules = buildSiteBypassRules(state, { target: profile.target });
  const selectedScopeUnsupported = scope === 'selected-sites'
    && configuredRulesetIds.length > 0
    && profile.selectedSiteScopeSupported !== true;

  if (scope === 'all-sites') {
    // Broad static rulesets are enabled only after the user explicitly selects
    // All websites. Safari packages contain a Safari-specific rule compilation.
    await syncDynamicRange(dnr, isManagedBypassRule, desiredBypassRules);
    enabledRulesets = await syncStaticRulesets(dnr, configuredRulesetIds);
    await syncDynamicRange(dnr, isManagedBuiltInRule, []);
  } else {
    // Never install Chrome topDomains rules in browsers that do not document or
    // confirm that condition: some engines ignore unknown condition properties.
    enabledRulesets = await syncStaticRulesets(dnr, []);
    if (configuredRulesetIds.length && hasSites && !selectedScopeUnsupported) {
      const catalog = await getBuiltInCatalog(browserApi, options);
      if (!isCatalogCompleteForRulesets(catalog, configuredRulesetIds)) {
        throw new Error('Packaged protection rules could not be loaded completely; selected-site protection was not activated.');
      }
      scopedRules = buildScopedBuiltInRules(state, catalog, options);
    }
    await syncDynamicRange(dnr, isManagedBypassRule, desiredBypassRules);
    await syncDynamicRange(dnr, isManagedBuiltInRule, scopedRules);
  }

  const dynamicBuiltInIds = new Set(scopedRules.map((rule) => rule.id));
  const activeCategories = {
    adsAndTrackers: enabledRulesets.includes(PROTECTION_RULESETS.adsAndTrackers.id)
      || scopedRules.some((rule) => rule.id >= DYNAMIC_BUILTIN_RULE_ID_BASE && rule.id < DYNAMIC_BUILTIN_RULE_ID_BASE + DYNAMIC_BUILTIN_RULESET_STRIDE),
    cryptominers: enabledRulesets.includes(PROTECTION_RULESETS.cryptominers.id)
      || scopedRules.some((rule) => rule.id >= DYNAMIC_BUILTIN_RULE_ID_BASE + DYNAMIC_BUILTIN_RULESET_STRIDE && rule.id < DYNAMIC_BUILTIN_RULE_ID_BASE + 2 * DYNAMIC_BUILTIN_RULESET_STRIDE)
  };

  return {
    supported: true,
    synchronized: !selectedScopeUnsupported,
    scopeSupported: !selectedScopeUnsupported,
    scopeWarning: selectedScopeUnsupported ? profile.selectedSiteScopeReason : null,
    backend: profile.backend,
    target: profile.target,
    scopeMode: profile.scopeMode,
    enabledRulesets,
    activeCategories,
    protectionScope: scope,
    protectedSiteCount: getProtectedSiteDomains(state).length,
    selectedSiteRuleCount: scopedRules.length,
    siteBypassRuleCount: desiredBypassRules.length,
    dynamicBuiltInRuleIds: [...dynamicBuiltInIds]
  };
}

export async function getProtectionEngineStatus(browserApi, state, options = {}) {
  const profile = options.profile ?? await getNetworkBackendProfile(browserApi, options);
  const dnr = browserApi?.declarativeNetRequest;
  if (!profile.supported) {
    return {
      supported: false,
      synchronized: false,
      activeCategories: { adsAndTrackers: false, cryptominers: false },
      configuredCategories: {
        adsAndTrackers: state?.preferences?.adAndTrackerProtection === true,
        cryptominers: state?.preferences?.cryptominerProtection === true
      },
      error: profile.error,
      backend: profile.backend,
      target: profile.target
    };
  }
  try {
    const [enabledRulesets, dynamicRules] = await Promise.all([dnr.getEnabledRulesets(), dnr.getDynamicRules()]);
    const scope = state?.preferences?.protectionScope === 'all-sites' ? 'all-sites' : 'selected-sites';
    const configured = getDesiredRulesetIds(state);
    const scopeSupported = scope === 'all-sites' || configured.length === 0 || profile.selectedSiteScopeSupported === true;
    const desiredStatic = scope === 'all-sites' ? configured : [];
    const activeSites = getProtectedSiteDomains(state).filter((hostname) => state?.siteOverrides?.[hostname] !== false);
    const pausedRules = dynamicRules.filter(isManagedBypassRule);
    const expectedBypasses = buildSiteBypassRules(state, { target: profile.target });
    const bypassesSynchronized = expectedBypasses.length === pausedRules.length
      && expectedBypasses.every((expected) => {
        const actual = pausedRules.find((rule) => rule.id === expected.id);
        return actual && rulesEqual(actual, expected);
      });
    const scopedRules = dynamicRules.filter(isManagedBuiltInRule);
    const hasConfigured = configured.length > 0;
    const needsSiteSelection = scope === 'selected-sites' && hasConfigured && activeSites.length === 0 && scopeSupported;
    const staticSynchronized = Object.values(PROTECTION_RULESETS).every(({ id }) => desiredStatic.includes(id) === enabledRulesets.includes(id));
    let expectedScopedRules = [];
    let catalogAvailable = true;
    if (scope === 'selected-sites' && hasConfigured && activeSites.length > 0 && state?.globalEnabled && scopeSupported) {
      const catalog = await getBuiltInCatalog(browserApi, options);
      catalogAvailable = isCatalogCompleteForRulesets(catalog, configured);
      if (catalogAvailable) expectedScopedRules = buildScopedBuiltInRules(state, catalog, options);
    }
    const scopedRulesSynchronized = expectedScopedRules.length === scopedRules.length
      && expectedScopedRules.every((expected) => {
        const actual = scopedRules.find((rule) => rule.id === expected.id);
        return actual && rulesEqual(actual, expected);
      });
    const selectedRuleCount = scope === 'selected-sites' ? scopedRules.length : 0;
    const scopedStateKnown = catalogAvailable || !hasConfigured || activeSites.length === 0 || !state?.globalEnabled || !scopeSupported;
    const synchronized = staticSynchronized && bypassesSynchronized && scopedRulesSynchronized && scopedStateKnown;
    return {
      supported: true,
      synchronized,
      scopeSupported,
      scopeWarning: scopeSupported ? null : profile.selectedSiteScopeReason,
      backend: profile.backend,
      target: profile.target,
      scopeMode: profile.scopeMode,
      globalEnabled: state?.globalEnabled === true,
      protectionScope: scope,
      protectedSites: activeSites,
      protectedSiteCount: activeSites.length,
      needsSiteSelection,
      permissionRequired: false,
      activeCategories: {
        adsAndTrackers: enabledRulesets.includes(PROTECTION_RULESETS.adsAndTrackers.id)
          || scopedRules.some((rule) => rule.id >= DYNAMIC_BUILTIN_RULE_ID_BASE && rule.id < DYNAMIC_BUILTIN_RULE_ID_BASE + DYNAMIC_BUILTIN_RULESET_STRIDE),
        cryptominers: enabledRulesets.includes(PROTECTION_RULESETS.cryptominers.id)
          || scopedRules.some((rule) => rule.id >= DYNAMIC_BUILTIN_RULE_ID_BASE + DYNAMIC_BUILTIN_RULESET_STRIDE && rule.id < DYNAMIC_BUILTIN_RULE_ID_BASE + 2 * DYNAMIC_BUILTIN_RULESET_STRIDE)
      },
      configuredCategories: {
        adsAndTrackers: state?.preferences?.adAndTrackerProtection === true,
        cryptominers: state?.preferences?.cryptominerProtection === true
      },
      siteBypassRuleCount: pausedRules.length,
      expectedSiteBypassRuleCount: expectedBypasses.length,
      selectedSiteRuleCount: selectedRuleCount,
      expectedSelectedSiteRuleCount: expectedScopedRules.length,
      builtInCatalogAvailable: catalogAvailable,
      pausedSiteLimit: MAX_SITE_BYPASS_RULES,
      protectedSiteLimit: MAX_PROTECTED_SITES,
      rules: {
        adsAndTrackers: PROTECTION_RULESETS.adsAndTrackers,
        cryptominers: PROTECTION_RULESETS.cryptominers
      }
    };
  } catch (error) {
    return { supported: true, synchronized: false, scopeSupported: false, error: error?.message ?? 'Could not read protection status.' };
  }
}

export function getManagedBuiltInRuleBounds() {
  return { start: MANAGED_BUILTIN_START, end: MANAGED_BUILTIN_END };
}

export function getManagedSiteBypassRuleBounds() {
  return { start: MANAGED_BYPASS_START, end: MANAGED_BYPASS_END };
}
