const DNR_TO_WEBREQUEST_TYPES = Object.freeze({
  main_frame: 'main_frame',
  sub_frame: 'sub_frame',
  stylesheet: 'stylesheet',
  script: 'script',
  image: 'image',
  font: 'font',
  xmlhttprequest: 'xmlhttprequest',
  ping: 'ping',
  media: 'media',
  websocket: 'websocket',
  other: 'other'
});

function parseHost(value) {
  if (typeof value !== 'string' || !value) return '';
  try { return new URL(value).hostname.toLowerCase(); } catch { return ''; }
}

function hostMatches(host, domains) {
  if (!host || !Array.isArray(domains) || !domains.length) return false;
  return domains.some((domain) => {
    const candidate = String(domain).toLowerCase().replace(/^\.+|\.+$/g, '');
    return candidate && (host === candidate || host.endsWith(`.${candidate}`));
  });
}

function matchUrlFilter(pattern, rawUrl) {
  if (typeof pattern !== 'string' || !pattern) return false;
  const value = rawUrl.toLowerCase();
  const filter = pattern.toLowerCase();
  // LocalCache's current packaged corpus uses path fragments (for example
  // /coinhive.min.js). Preserve exact DNR-style ||domain^ handling as well.
  if (filter.startsWith('||')) {
    const body = filter.slice(2).split('^')[0].split('/')[0];
    const host = parseHost(rawUrl);
    return body ? hostMatches(host, [body]) : false;
  }
  if (filter.startsWith('|')) return value.startsWith(filter.replace(/^\|/, '').replace(/\|$/, ''));
  return value.includes(filter.replaceAll('|', ''));
}

function requestHostMatches(condition, details) {
  if (Array.isArray(condition.requestDomains) && !hostMatches(parseHost(details.url), condition.requestDomains)) return false;
  if (Array.isArray(condition.excludedRequestDomains) && hostMatches(parseHost(details.url), condition.excludedRequestDomains)) return false;
  return true;
}

function initiatorMatches(condition, details) {
  const initiator = parseHost(details.initiator ?? details.documentUrl ?? details.originUrl ?? '');
  if (Array.isArray(condition.initiatorDomains) && !hostMatches(initiator, condition.initiatorDomains)) return false;
  if (Array.isArray(condition.excludedInitiatorDomains) && hostMatches(initiator, condition.excludedInitiatorDomains)) return false;
  return true;
}

function resourceTypeMatches(condition, details) {
  if (!Array.isArray(condition.resourceTypes) || !condition.resourceTypes.length) return true;
  const type = DNR_TO_WEBREQUEST_TYPES[details.type] ?? 'other';
  return condition.resourceTypes.includes(type);
}

function isRuleMatch(rule, details) {
  const condition = rule?.condition ?? {};
  if (!details?.url || !requestHostMatches(condition, details)) return false;
  if (!initiatorMatches(condition, details)) return false;
  if (!resourceTypeMatches(condition, details)) return false;
  if (condition.urlFilter && !matchUrlFilter(condition.urlFilter, details.url)) return false;
  if (condition.regexFilter) return false; // Not used by the packaged Opera corpus.
  // Safe fallback: do not approximate DNR first/third-party semantics with
  // hostname inequality. Proper same-site classification needs a public suffix
  // list; uncertain classifications must not block.
  if (condition.domainType) return false;
  return true;
}

export function decideWebRequestAction(rules, details) {
  const matches = [...(Array.isArray(rules) ? rules : [])]
    .filter((rule) => isRuleMatch(rule, details))
    .sort((a, b) => (b.priority ?? 1) - (a.priority ?? 1) || (a.id ?? 0) - (b.id ?? 0));
  const winner = matches[0];
  if (!winner) return { action: 'none', matchedRuleId: null };
  if (winner.action?.type === 'block') return { action: 'block', matchedRuleId: winner.id };
  if (winner.action?.type === 'allow') return { action: 'allow', matchedRuleId: winner.id };
  return { action: 'none', matchedRuleId: winner.id, unsupportedAction: winner.action?.type ?? null };
}

export function selectOperaRules({ globalEnabled = true, adsEnabled, minersEnabled, adsRules = [], minerRules = [] }) {
  if (!globalEnabled) return [];
  return [
    ...(adsEnabled ? adsRules : []),
    ...(minersEnabled ? minerRules : [])
  ].filter((rule) => rule && ['allow', 'block'].includes(rule.action?.type));
}
