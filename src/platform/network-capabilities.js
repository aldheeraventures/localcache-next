import { BUILD_TARGET } from './build-target.js';

const DNR_REQUIRED_METHODS = Object.freeze([
  'getEnabledRulesets',
  'updateEnabledRulesets',
  'getDynamicRules',
  'updateDynamicRules'
]);
const TOP_DOMAIN_PROBE_RULE_ID = 2_147_000_000;
const profileCache = new WeakMap();

function hasMethods(value, names) {
  return Boolean(value) && names.every((name) => typeof value[name] === 'function');
}

export function getBuildTarget() {
  return BUILD_TARGET;
}

export function hasDeclarativeNetworkBackend(browserApi) {
  return hasMethods(browserApi?.declarativeNetRequest, DNR_REQUIRED_METHODS);
}

export function hasDynamicDeclarativeNetworkBackend(browserApi) {
  return hasMethods(browserApi?.declarativeNetRequest, ['getDynamicRules', 'updateDynamicRules']);
}

function safariRegexForDomains(domains) {
  const safeDomains = [...new Set((Array.isArray(domains) ? domains : [])
    .filter((domain) => typeof domain === 'string' && /^[a-z0-9.-]{1,253}$/i.test(domain))
    .map((domain) => domain.toLowerCase()))].sort();
  if (!safeDomains.length) return null;
  const escaped = safeDomains.map((domain) => domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  // Match the domain itself or any subdomain, with a host boundary. This is
  // used only for Safari's documented regexFilter subset, which does not list
  // requestDomains. It intentionally does not infer an initiator/top-frame.
  return `^(?:https?|wss?)://(?:[^/?#]*\\.)?(?:${escaped.join('|')})(?::[0-9]+)?(?:/|\\?|#|$)`;
}

export function adaptDnrRuleForTarget(rule, target = BUILD_TARGET) {
  if (!rule || typeof rule !== 'object' || !rule.condition) return null;
  const copy = structuredClone(rule);
  const condition = copy.condition;
  if (target !== 'safari') return copy;

  // Safari's current stable documentation lists only a subset of RuleCondition.
  // Never rely on unlisted request/initiator/top-frame domain properties.
  if (condition.initiatorDomains || condition.excludedInitiatorDomains
    || condition.topDomains || condition.excludedTopDomains) return null;

  if (Array.isArray(condition.requestDomains)) {
    const regexFilter = safariRegexForDomains(condition.requestDomains);
    if (!regexFilter) return null;
    if (condition.regexFilter || condition.urlFilter) return null;
    delete condition.requestDomains;
    condition.regexFilter = regexFilter;
    condition.isUrlFilterCaseSensitive = false;
  }
  return copy;
}

export function buildSafariDomainBypassRule(rule) {
  if (!rule?.condition?.requestDomains?.length) return rule;
  const domains = [...new Set(rule.condition.requestDomains)].filter((domain) =>
    typeof domain === 'string' && /^[a-z0-9.-]{1,253}$/i.test(domain));
  if (domains.length !== 1) return null;
  const copy = structuredClone(rule);
  delete copy.condition.requestDomains;
  copy.condition.urlFilter = `||${domains[0].toLowerCase()}^`;
  return copy;
}

async function probeTopDomainConditions(dnr) {
  if (!hasMethods(dnr, ['getDynamicRules', 'updateDynamicRules'])) return false;
  let installed = false;
  try {
    const current = await dnr.getDynamicRules();
    if (!Array.isArray(current) || current.some((rule) => rule.id === TOP_DOMAIN_PROBE_RULE_ID)) return false;
    // A reserved, impossible-domain allow rule is added and immediately removed.
    // It cannot affect ordinary traffic. Read-back catches browsers that silently
    // ignore unknown condition properties instead of rejecting the rule.
    await dnr.updateDynamicRules({ addRules: [{
      id: TOP_DOMAIN_PROBE_RULE_ID,
      priority: 1,
      action: { type: 'allow' },
      condition: {
        urlFilter: '||localcache-capability-probe.invalid^',
        topDomains: ['localcache-capability-probe.invalid'],
        excludedTopDomains: ['excluded.localcache-capability-probe.invalid'],
        resourceTypes: ['script']
      }
    }] });
    installed = true;
    const after = await dnr.getDynamicRules();
    const installedRule = Array.isArray(after) ? after.find((rule) => rule.id === TOP_DOMAIN_PROBE_RULE_ID) : null;
    return installedRule?.condition?.topDomains?.[0] === 'localcache-capability-probe.invalid'
      && installedRule?.condition?.excludedTopDomains?.[0] === 'excluded.localcache-capability-probe.invalid';
  } catch {
    return false;
  } finally {
    if (installed) {
      try { await dnr.updateDynamicRules({ removeRuleIds: [TOP_DOMAIN_PROBE_RULE_ID] }); }
      catch { /* A later reconciliation will surface a DNR error; never mask the original capability result. */ }
    }
  }
}

export async function getNetworkBackendProfile(browserApi, options = {}) {
  const target = options.target ?? BUILD_TARGET;
  const dnr = browserApi?.declarativeNetRequest;
  const requiredMethods = options.require === 'dynamic'
    ? ['getDynamicRules', 'updateDynamicRules'] : DNR_REQUIRED_METHODS;
  if (!hasMethods(dnr, requiredMethods)) {
    return {
      supported: false,
      target,
      backend: 'unavailable',
      scopeMode: 'none',
      safariRuleAdaptation: false,
      error: 'This browser does not expose the required Declarative Net Request methods. Network protection is unavailable in this package.'
    };
  }

  let topLevelScopeSupported = false;
  if (target === 'chromium' && options.probeTopLevelScope !== false) {
    const cacheKey = dnr;
    let probe = profileCache.get(cacheKey);
    if (!probe) {
      probe = probeTopDomainConditions(dnr);
      profileCache.set(cacheKey, probe);
    }
    topLevelScopeSupported = options.topLevelScopeSupported ?? await probe;
  }

  const scopeMode = topLevelScopeSupported ? 'top-level-sites' : 'all-sites-only';
  return {
    supported: true,
    target,
    backend: 'declarativeNetRequest',
    scopeMode,
    selectedSiteScopeSupported: topLevelScopeSupported,
    safariRuleAdaptation: target === 'safari',
    selectedSiteScopeReason: topLevelScopeSupported
      ? null
      : target === 'firefox'
        ? 'This Firefox package uses documented DNR capabilities but does not currently claim Chrome top-level-domain rule semantics. Select All websites for network filtering.'
        : target === 'safari'
          ? 'Safari’s documented DNR condition subset does not include top-level or request-domain scoping. Select All websites for network filtering.'
          : target === 'opera'
            ? 'Opera DNR availability is not established by its current official API index. This package only enables network filtering if the required DNR methods are present, and does not claim selected-site scoping.'
            : 'The browser did not confirm support for both topDomains and excludedTopDomains in dynamic rules. Select All websites for network filtering.'
  };
}
