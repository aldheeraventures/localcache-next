import { buildFilterSourceRules, FILTER_LIMITS, parseFilterSource } from './filter-parser.js';
import { FILTER_UPDATE_INTERVAL_DAYS, MAX_PROTECTED_SITES } from '../shared/constants.js';
import { adaptDnrRuleForTarget, getNetworkBackendProfile } from '../platform/network-capabilities.js';
import {
  FILTER_RULE_ID_BASE,
  FILTER_RULE_PRIORITY,
  FILTER_RULES_PER_SOURCE,
  validateFilterSourceUrl,
  validateFilterMetadataUrl
} from './filter-source-store.js';

export const FILTER_SOURCE_TIMEOUT_MS = 12_000;

const BUILT_IN_RULESETS = Object.freeze([
  { path: 'rules/ads-and-trackers.json', rulesetId: 'ruleset_ads_trackers', label: 'Built-in Ads & trackers' },
  { path: 'rules/cryptominers.json', rulesetId: 'ruleset_cryptominers', label: 'Built-in Cryptominer' }
]);

export async function loadBuiltInRuleCatalog(runtimeApi, fetchImpl = globalThis.fetch) {
  if (typeof runtimeApi?.getURL !== 'function' || typeof fetchImpl !== 'function') return [];
  const output = [];
  for (const ruleset of BUILT_IN_RULESETS) {
    try {
      const response = await fetchImpl(runtimeApi.getURL(ruleset.path), { credentials: 'omit', cache: 'no-cache' });
      if (!response.ok) continue;
      const rules = await response.json();
      if (!Array.isArray(rules)) continue;
      for (const rule of rules) {
        if (Number.isInteger(rule?.id) && rule?.condition && rule?.action?.type) {
          output.push({ rulesetId: ruleset.rulesetId, label: ruleset.label, rule });
        }
      }
    } catch {
      // Diagnostics remain available with reduced explanations if a packaged
      // metadata file cannot be loaded. Never fetch remote rule metadata.
    }
  }
  return output;
}

export function requiresFilterSourceReview(existing, updated) {
  return existing?.enabled === true
    && typeof existing?.contentHash === 'string'
    && typeof updated?.contentHash === 'string'
    && updated.contentHash !== existing.contentHash;
}

export function applyFilterSourceUpdatePolicy(existing, updated) {
  const next = { ...updated };
  const contentChanged = typeof existing?.contentHash === 'string'
    && typeof next.contentHash === 'string'
    && next.contentHash !== existing.contentHash;

  if (contentChanged) {
    next.reviewStatus = 'unreviewed';
    next.reviewedAt = null;
    next.autoUpdate = false;
    next.nextUpdateAt = null;
  }

  if (requiresFilterSourceReview(existing, next)) {
    next.enabled = false;
    next.lastError = (next.exceptionLineCount ?? 0) > 0
      ? 'Disabled after the list content changed. It now contains ABP exception lines that LocalCache does not apply; inspect the domain preview before re-enabling.'
      : 'Disabled after the list content changed. Inspect the new domain preview and publisher/licence details before re-enabling.';
  }

  return next;
}

export function getFilterSourcePermissionPattern(rawUrl) {
  const url = validateFilterSourceUrl(rawUrl);
  return `https://${url.hostname}/*`;
}

async function readBoundedResponse(response, maxBytes = FILTER_LIMITS.maxBytes) {
  const declaredLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) throw new Error('Filter source is larger than the allowed download size.');

  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('Filter source is larger than the allowed download size.');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock?.();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return { bytes, text: new TextDecoder('utf-8', { fatal: false }).decode(bytes) };
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw new Error('Filter source is larger than the allowed download size.');
  return { bytes, text: new TextDecoder('utf-8', { fatal: false }).decode(bytes) };
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
}

export async function fetchAndPrepareFilterSource({ source, url, name, details = {}, slot, fetchImpl = globalThis.fetch, now = () => new Date() }) {
  const parsedUrl = validateFilterSourceUrl(url ?? source?.url);
  const publisher = String(details.publisher ?? source?.publisher ?? '').trim().slice(0, 120);
  const publisherUrl = validateFilterMetadataUrl(details.publisherUrl ?? source?.publisherUrl, 'Publisher URL');
  const license = String(details.license ?? source?.license ?? '').trim().slice(0, 120);
  const licenseUrl = validateFilterMetadataUrl(details.licenseUrl ?? source?.licenseUrl, 'License URL');
  if (typeof fetchImpl !== 'function') throw new Error('Filter-source fetching is unavailable in this browser.');
  const headers = { Accept: 'text/plain, text/*;q=0.9, application/octet-stream;q=0.8' };
  if (source?.etag) headers['If-None-Match'] = source.etag;
  if (source?.lastModified) headers['If-Modified-Since'] = source.lastModified;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FILTER_SOURCE_TIMEOUT_MS);
  try {
    const response = await fetchImpl(parsedUrl.toString(), {
      method: 'GET',
      headers,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    });

    const checkedAt = now().toISOString();
    if (response.status === 304 && source) {
      return { ...source, publisher, publisherUrl, license, licenseUrl, lastCheckedAt: checkedAt, lastError: null };
    }
    if (!response.ok) throw new Error(`Filter source returned HTTP ${response.status}.`);
    const contentType = response.headers?.get?.('content-type')?.toLowerCase() ?? '';
    if (/text\/html|application\/(?:json|xml)|image\//.test(contentType)) {
      throw new Error('The URL returned HTML, JSON, XML or an image instead of a plain-text filter list.');
    }

    const { bytes, text } = await readBoundedResponse(response);
    if (!text.trim()) throw new Error('The filter source is empty.');
    const parsed = parseFilterSource(text);
    if (!parsed.stats.uniqueDomains) throw new Error('No supported domain-blocking rules were found. This source format is not supported.');
    const activeSlot = Number.isInteger(slot) ? slot : source?.slot;
    const rules = buildFilterSourceRules(parsed, activeSlot, FILTER_RULE_PRIORITY, FILTER_RULE_ID_BASE, FILTER_RULES_PER_SOURCE);
    if (!rules.length) throw new Error('The filter source did not produce any usable rules.');
    const contentHash = await sha256(bytes);
    const domainPreview = [...new Set(parsed.groups.flatMap((group) => group.domains))].sort().slice(0, 40);
    const contentChanged = Boolean(source?.contentHash && source.contentHash !== contentHash);

    return {
      id: source?.id ?? crypto.randomUUID(),
      slot: activeSlot,
      url: parsedUrl.toString(),
      name: String(name ?? source?.name ?? parsedUrl.hostname).trim().slice(0, 80) || parsedUrl.hostname,
      publisher, publisherUrl, license, licenseUrl,
      reviewStatus: contentChanged ? 'unreviewed' : (source?.reviewStatus === 'reviewed-by-user' ? 'reviewed-by-user' : 'unreviewed'),
      reviewedAt: contentChanged ? null : (source?.reviewedAt ?? null),
      domainPreview,
      enabled: source?.enabled === true,
      rules,
      domainCount: parsed.stats.uniqueDomains,
      unsupportedLineCount: parsed.stats.unsupportedLines + parsed.stats.invalidLines,
      exceptionLineCount: parsed.stats.exceptionLines,
      ignoredLineCount: parsed.stats.ignoredLines,
      lastCheckedAt: checkedAt,
      lastUpdatedAt: checkedAt,
      etag: response.headers?.get?.('etag')?.slice(0, 512) ?? null,
      lastModified: response.headers?.get?.('last-modified')?.slice(0, 128) ?? null,
      contentHash,
      autoUpdate: !contentChanged && source?.autoUpdate === true,
      updateIntervalDays: FILTER_UPDATE_INTERVAL_DAYS.includes(source?.updateIntervalDays) ? source.updateIntervalDays : 7,
      nextUpdateAt: !contentChanged && source?.autoUpdate === true ? (source?.nextUpdateAt ?? null) : null,
      lastAutoUpdateAt: source?.lastAutoUpdateAt ?? null,
      updateFailureCount: contentChanged ? 0 : (Number.isInteger(source?.updateFailureCount) ? source.updateFailureCount : 0),
      lastError: null
    };
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('Filter-source request or response timed out.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function stableRule(rule) {
  return JSON.stringify({
    id: rule.id,
    priority: rule.priority,
    action: rule.action,
    condition: Object.fromEntries(Object.entries(rule.condition).map(([key, value]) => [
      key, Array.isArray(value) ? [...value].sort() : value
    ]).sort(([a], [b]) => a.localeCompare(b)))
  });
}

function getSelectedSiteConditions(state) {
  const scope = state?.preferences?.protectionScope === 'all-sites' ? 'all-sites' : 'selected-sites';
  if (scope === 'all-sites') return null;
  const activeDomains = [...new Set((Array.isArray(state?.protectedSites) ? state.protectedSites : [])
    .filter((domain) => typeof domain === 'string' && /^[a-z0-9.-]{1,253}$/.test(domain))
    .map((domain) => domain.toLowerCase()))].sort().slice(0, MAX_PROTECTED_SITES)
    .filter((domain) => state?.siteOverrides?.[domain] !== false);
  if (!activeDomains.length) return { topDomains: [], excludedTopDomains: [] };
  const paused = Object.entries(state?.siteOverrides ?? {})
    .filter(([domain, enabled]) => enabled === false && /^[a-z0-9.-]{1,253}$/.test(domain))
    .map(([domain]) => domain.toLowerCase())
    .filter((domain) => (Array.isArray(state?.protectedSites) ? state.protectedSites : []).some((site) => domain === site || domain.endsWith(`.${site}`)))
    .sort().slice(0, 256);
  return { topDomains: activeDomains, excludedTopDomains: paused };
}

function rulesEqual(a, b) { return stableRule(a) === stableRule(b); }

export function getManagedFilterRuleBounds() {
  return {
    start: FILTER_RULE_ID_BASE + 1,
    end: FILTER_RULE_ID_BASE + FILTER_LIMITS.maxSources * FILTER_RULES_PER_SOURCE
  };
}

export async function syncFilterSourceRules(browserApi, state, sourceState, options = {}) {
  const dnr = browserApi?.declarativeNetRequest;
  const scopeConditions = getSelectedSiteConditions(state);
  const profile = options.profile ?? await getNetworkBackendProfile(browserApi, {
    ...options, require: 'dynamic', probeTopLevelScope: scopeConditions !== null
  });
  if (!profile.supported) {
    return {
      supported: false, active: 0,
      configured: sourceState.sources.reduce((sum, source) => sum + source.rules.length, 0),
      enabledSources: 0, scopeSupported: false, error: profile.error
    };
  }

  const siteScopeReady = scopeConditions === null || scopeConditions.topDomains.length > 0;
  const selectedScopeUnsupported = scopeConditions !== null && profile.selectedSiteScopeSupported !== true;
  const shouldRun = state?.globalEnabled === true && state?.preferences?.adAndTrackerProtection === true
    && siteScopeReady && !selectedScopeUnsupported;
  const desired = shouldRun
    ? sourceState.sources.filter((source) => source.enabled).flatMap((source) => source.rules.map((rule) => {
      const scopedRule = {
        ...rule,
        condition: scopeConditions ? {
          ...rule.condition,
          topDomains: scopeConditions.topDomains,
          ...(scopeConditions.excludedTopDomains.length ? { excludedTopDomains: scopeConditions.excludedTopDomains } : {})
        } : rule.condition
      };
      return adaptDnrRuleForTarget(scopedRule, profile.target);
    }).filter(Boolean))
    : [];
  if (desired.length > FILTER_LIMITS.maxTotalRules) throw new Error(`Enabled filter sources exceed the ${FILTER_LIMITS.maxTotalRules}-rule safety cap.`);

  const { start, end } = getManagedFilterRuleBounds();
  const allCurrent = await dnr.getDynamicRules();
  const current = allCurrent.filter((rule) => rule.id >= start && rule.id <= end);
  const currentById = new Map(current.map((rule) => [rule.id, rule]));
  const desiredById = new Map(desired.map((rule) => [rule.id, rule]));
  const removeRuleIds = [];
  const addRules = [];
  for (const [id, rule] of currentById) {
    const next = desiredById.get(id);
    if (!next || !rulesEqual(rule, next)) removeRuleIds.push(id);
  }
  for (const [id, rule] of desiredById) {
    const old = currentById.get(id);
    if (!old || !rulesEqual(old, rule)) addRules.push(rule);
  }
  if (removeRuleIds.length || addRules.length) await dnr.updateDynamicRules({ removeRuleIds, addRules });
  return {
    supported: true,
    active: desired.length,
    configured: sourceState.sources.reduce((sum, source) => sum + source.rules.length, 0),
    enabledSources: shouldRun ? sourceState.sources.filter((source) => source.enabled).length : 0,
    permissionRequired: false,
    scopeSupported: !selectedScopeUnsupported,
    scopeWarning: selectedScopeUnsupported ? profile.selectedSiteScopeReason : null,
    skippedUnsupportedRuleCount: shouldRun ? sourceState.sources.filter((source) => source.enabled)
      .reduce((sum, source) => sum + source.rules.length, 0) - desired.length : 0,
    siteSelectionRequired: scopeConditions !== null && scopeConditions.topDomains.length === 0 && sourceState.sources.some((source) => source.enabled),
    categoryRequired: sourceState.sources.some((source) => source.enabled) && !state?.preferences?.adAndTrackerProtection
  };
}

function describeRuleCondition(condition = {}) {
  const parts = [];
  if (Array.isArray(condition.requestDomains) && condition.requestDomains.length) {
    const domains = condition.requestDomains.slice(0, 5);
    parts.push(`Destination domain${condition.requestDomains.length === 1 ? '' : 's'}: ${domains.join(', ')}${condition.requestDomains.length > domains.length ? ` +${condition.requestDomains.length - domains.length} more` : ''}`);
  }
  if (Array.isArray(condition.initiatorDomains) && condition.initiatorDomains.length) {
    const domains = condition.initiatorDomains.slice(0, 5);
    parts.push(`Initiating site${condition.initiatorDomains.length === 1 ? '' : 's'}: ${domains.join(', ')}${condition.initiatorDomains.length > domains.length ? ` +${condition.initiatorDomains.length - domains.length} more` : ''}`);
  }
  if (Array.isArray(condition.resourceTypes) && condition.resourceTypes.length) {
    const labels = condition.resourceTypes.map((type) => ({ xmlhttprequest: 'network requests', sub_frame: 'embedded frames' })[type] ?? type.replaceAll('_', ' '));
    parts.push(`Resource types: ${labels.join(', ')}`);
  }
  if (condition.domainType === 'thirdParty') parts.push('Third-party requests only');
  else if (condition.domainType === 'firstParty') parts.push('First-party requests only');
  if (typeof condition.urlFilter === 'string') parts.push(`URL pattern condition: ${condition.urlFilter.slice(0, 100)}`);
  if (typeof condition.regexFilter === 'string') parts.push('Regular-expression URL condition');
  return parts.length ? parts.join(' · ') : 'The matched rule condition is not available in this browser response.';
}

function explainAction(actionType) {
  switch (actionType) {
    case 'block': return 'Blocks a request when all conditions below match.';
    case 'allow': return 'Allows a matching request and can override lower-priority block rules from this extension.';
    case 'allowAllRequests': return 'Exempts eligible requests on this site from lower-priority rules.';
    case 'redirect': return 'Redirects a request when the rule conditions match.';
    case 'modifyHeaders': return 'Modifies request or response headers when the rule conditions match.';
    default: return 'Chrome reported this rule as matched, but LocalCache could not classify its action.';
  }
}

export async function getMatchedRuleDiagnostics(browserApi, tabId, sources = [], builtInRules = []) {
  if (!Number.isSafeInteger(tabId) || tabId < 0) throw new Error('Open the dashboard from the LocalCache toolbar on the website you want to inspect.');
  if (typeof browserApi?.declarativeNetRequest?.getMatchedRules !== 'function') throw new Error('This browser does not provide matched-rule diagnostics.');
  const [result, dynamicRules] = await Promise.all([
    browserApi.declarativeNetRequest.getMatchedRules({ tabId }),
    browserApi.declarativeNetRequest.getDynamicRules?.() ?? Promise.resolve([])
  ]);
  const dynamicById = new Map((Array.isArray(dynamicRules) ? dynamicRules : []).map((rule) => [rule.id, rule]));
  const sourceRules = sources.flatMap((source) => source.rules.map((rule) => ({ rule, source })));
  const builtInByKey = new Map(builtInRules.map((entry) => [`${entry.rulesetId}:${entry.rule.id}`, entry]));
  const rulesMatched = Array.isArray(result?.rulesMatchedInfo) ? result.rulesMatchedInfo : [];
  return rulesMatched.slice(-30).reverse().map((entry) => {
    const rule = entry.rule ?? entry;
    const ruleId = rule.ruleId ?? rule.rule?.ruleId ?? null;
    const rulesetId = rule.rulesetId ?? rule.rule?.rulesetId ?? null;
    const custom = sourceRules.find((item) => ruleId && item.rule.id === ruleId);
    const dynamicRule = Number.isInteger(ruleId) ? dynamicById.get(ruleId) : null;
    const builtIn = builtInByKey.get(`${rulesetId}:${ruleId}`);
    const matchedRule = custom?.rule ?? dynamicRule ?? builtIn?.rule ?? null;
    const actionType = matchedRule?.action?.type
      ?? (rulesetId === 'ruleset_ads_trackers' && [1, 2].includes(ruleId) ? 'allow'
        : rulesetId === 'ruleset_ads_trackers' || rulesetId === 'ruleset_cryptominers' ? 'block' : 'unknown');
    const action = ['allow', 'allowAllRequests'].includes(actionType) ? 'allow'
      : actionType === 'block' ? 'block'
        : actionType === 'redirect' ? 'redirect'
          : actionType === 'modifyHeaders' ? 'modify' : 'unknown';
    const label = custom?.source.name
      ?? (dynamicRule?.action?.type === 'allowAllRequests' ? 'Per-site pause exemption'
        : builtIn?.label
          ?? (rulesetId === 'ruleset_ads_trackers' ? 'Built-in Ads & trackers'
            : rulesetId === 'ruleset_cryptominers' ? 'Built-in Cryptominer' : 'LocalCache network rule'));
    return {
      ruleId: Number.isInteger(ruleId) ? ruleId : null,
      rulesetId: typeof rulesetId === 'string' ? rulesetId : 'dynamic',
      label,
      action,
      actionType,
      explanation: explainAction(actionType),
      conditionSummary: describeRuleCondition(matchedRule?.condition ?? {}),
      sourceStatus: custom?.source.reviewStatus === 'reviewed-by-user' ? 'Reviewed by you' : custom ? 'User-added source · review status not confirmed' : (builtIn ? 'Packaged by LocalCache' : 'Rule details limited'),
      timeStamp: Number.isFinite(entry.timeStamp) ? entry.timeStamp : null
    };
  });
}
