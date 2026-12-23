export const FILTER_LIMITS = Object.freeze({
  maxBytes: 1_048_576,
  maxLines: 100_000,
  maxDomains: 20_000,
  maxRules: 500,
  domainsPerRule: 100,
  maxSources: 8,
  maxTotalRules: 2_000
});

const ABP_RESOURCE_TYPES = Object.freeze({
  script: 'script',
  image: 'image',
  stylesheet: 'stylesheet',
  xmlhttprequest: 'xmlhttprequest',
  xhr: 'xmlhttprequest',
  subdocument: 'sub_frame',
  media: 'media',
  font: 'font',
  websocket: 'websocket',
  ping: 'ping',
  other: 'other'
});
const DNR_RESOURCE_TYPES = new Set(Object.values(ABP_RESOURCE_TYPES));
const HOSTS_IPS = new Set(['0.0.0.0', '127.0.0.1', '::', '::1', '0:0:0:0:0:0:0:1']);
// Avoid broad public-suffix and shared-hosting rules that could disable large
// groups of unrelated websites when imported from a user-supplied list.
const UNSAFE_BROAD_DOMAINS = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'org.nz', 'govt.nz', 'co.jp', 'ne.jp', 'or.jp', 'co.in', 'firm.in', 'net.in',
  'org.in', 'gen.in', 'ind.in', 'gov.in', 'ac.in', 'com.br', 'com.cn', 'com.sg', 'com.hk',
  'com.mx', 'com.tr', 'com.tw', 'com.ar', 'com.pl', 'com.ua', 'com.ru', 'co.za', 'com.ng',
  'com.my', 'com.ph', 'com.pk', 'co.kr', 'co.id', 'co.il',
  'github.io', 'blogspot.com', 'wordpress.com', 'cloudfront.net', 'azurewebsites.net',
  'appspot.com', 'herokuapp.com', 'vercel.app', 'netlify.app', 'workers.dev', 'pages.dev',
  'firebaseapp.com', 'web.app', 's3.amazonaws.com', 'amazonaws.com', 'storage.googleapis.com',
  'googleusercontent.com', 'githubusercontent.com'
]);
const RESERVED_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.test', '.example', '.invalid', '.private', '.corp', '.intranet', '.home.arpa'];

export function canonicalFilterDomain(input) {
  if (typeof input !== 'string' || !input || input.length > 253) return null;
  const candidate = input.toLowerCase().replace(/\.$/, '');
  if (!candidate || candidate.startsWith('.') || candidate.endsWith('.') || candidate.includes('..')) return null;
  if (candidate === 'localhost' || candidate === 'home.arpa' || candidate.endsWith('.onion') || RESERVED_SUFFIXES.some((suffix) => candidate.endsWith(suffix)) || UNSAFE_BROAD_DOMAINS.has(candidate)) return null;
  try {
    const hostname = new URL(`http://${candidate}`).hostname;
    if (hostname !== candidate || hostname.length > 253 || !hostname.includes('.')) return null;
    if (/^\d+(?:\.\d+){3}$/.test(hostname) || hostname.includes(':')) return null;
    const labels = hostname.split('.');
    if (labels.some((label) => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) return null;
    return hostname;
  } catch {
    return null;
  }
}

function parseAbpLine(line) {
  if (line.startsWith('@@')) return { kind: 'exception' };
  const match = /^\|\|([a-z0-9.-]+)\^(?:\$([a-z0-9_,=-]+))?$/i.exec(line);
  if (!match) return null;
  const domain = canonicalFilterDomain(match[1]);
  if (!domain) return { kind: 'invalid' };

  const resourceTypes = [];
  let domainType;
  if (match[2]) {
    for (const rawOption of match[2].split(',')) {
      const option = rawOption.toLowerCase();
      if (option === 'third-party') {
        domainType = 'thirdParty';
        continue;
      }
      if (option.startsWith('~')) return { kind: 'unsupported' };
      const type = ABP_RESOURCE_TYPES[option];
      if (!type || !DNR_RESOURCE_TYPES.has(type)) return { kind: 'unsupported' };
      resourceTypes.push(type);
    }
  }
  return {
    kind: 'rule',
    domain,
    resourceTypes: resourceTypes.length ? [...new Set(resourceTypes)].sort() : null,
    domainType: domainType ?? null,
    format: 'abp'
  };
}

function parseLine(rawLine) {
  const line = rawLine.trim();
  if (!line || line.startsWith('!') || line.startsWith('#') || /^\[.*\]$/.test(line)) return { kind: 'ignored' };
  if (line.startsWith('@@')) return { kind: 'exception' };

  const abp = parseAbpLine(line);
  if (abp) return abp;

  const withoutComment = line.split(/\s+#/, 1)[0].trim();
  const parts = withoutComment.split(/\s+/);
  if (parts.length >= 2 && HOSTS_IPS.has(parts[0].toLowerCase())) {
    const domains = parts.slice(1).map(canonicalFilterDomain).filter(Boolean);
    if (!domains.length) return { kind: 'invalid' };
    return { kind: 'rules', domains, resourceTypes: null, domainType: null, format: 'hosts' };
  }

  if (parts.length === 1) {
    const domain = canonicalFilterDomain(parts[0]);
    if (domain) return { kind: 'rule', domain, resourceTypes: null, domainType: null, format: 'hosts' };
    return /^[a-z0-9.-]+$/i.test(parts[0]) ? { kind: 'invalid' } : { kind: 'unsupported' };
  }
  return { kind: 'unsupported' };
}

export function isValidFilterDomain(domain) {
  return typeof domain === 'string' && canonicalFilterDomain(domain) === domain;
}

export function parseFilterSource(text) {
  if (typeof text !== 'string') throw new TypeError('Filter source must be UTF-8 text.');
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > FILTER_LIMITS.maxBytes) throw new Error(`Filter source exceeds the ${FILTER_LIMITS.maxBytes}-byte limit.`);
  const normalized = text.replace(/^\uFEFF/, '');
  const lines = normalized.split(/\r?\n/);
  if (lines.length > FILTER_LIMITS.maxLines) throw new Error(`Filter source exceeds the ${FILTER_LIMITS.maxLines}-line limit.`);

  const groups = new Map();
  const domains = new Set();
  let ignoredLines = 0;
  let unsupportedLines = 0;
  let exceptionLines = 0;
  let invalidLines = 0;
  let acceptedLines = 0;
  let hostsLines = 0;
  let abpLines = 0;

  for (const rawLine of lines) {
    const result = parseLine(rawLine);
    if (result.kind === 'ignored') { ignoredLines += 1; continue; }
    if (result.kind === 'unsupported') { unsupportedLines += 1; continue; }
    if (result.kind === 'exception') { exceptionLines += 1; continue; }
    if (result.kind === 'invalid') { invalidLines += 1; continue; }
    const key = JSON.stringify([result.resourceTypes, result.domainType]);
    if (!groups.has(key)) groups.set(key, { resourceTypes: result.resourceTypes, domainType: result.domainType, domains: new Set() });
    const group = groups.get(key);
    for (const domain of result.domains ?? [result.domain]) {
      if (!group.domains.has(domain)) group.domains.add(domain);
      domains.add(domain);
      if (domains.size > FILTER_LIMITS.maxDomains) throw new Error(`Filter source exceeds the ${FILTER_LIMITS.maxDomains}-domain limit.`);
    }
    acceptedLines += 1;
    if (result.format === 'hosts') hostsLines += 1;
    if (result.format === 'abp') abpLines += 1;
  }

  const normalizedGroups = [...groups.values()]
    .map((group) => ({ ...group, domains: [...group.domains].sort() }))
    .filter((group) => group.domains.length)
    .sort((a, b) => JSON.stringify([a.resourceTypes, a.domainType]).localeCompare(JSON.stringify([b.resourceTypes, b.domainType])));

  return {
    groups: normalizedGroups,
    stats: {
      totalLines: lines.length,
      acceptedLines,
      ignoredLines,
      unsupportedLines,
      exceptionLines,
      invalidLines,
      uniqueDomains: domains.size,
      hostsLines,
      abpLines
    }
  };
}

export function buildFilterSourceRules(parsed, slot, priority = 20, idBase = 2_000_000, rulesPerSource = 500) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= FILTER_LIMITS.maxSources) throw new Error('Invalid filter-source slot.');
  if (!Number.isInteger(priority) || priority < 1 || priority > 100) throw new Error('Invalid filter priority.');
  const rules = [];
  for (const group of parsed.groups) {
    for (let offset = 0; offset < group.domains.length; offset += FILTER_LIMITS.domainsPerRule) {
      const condition = { requestDomains: group.domains.slice(offset, offset + FILTER_LIMITS.domainsPerRule) };
      if (group.resourceTypes?.length) condition.resourceTypes = [...group.resourceTypes];
      if (group.domainType) condition.domainType = group.domainType;
      rules.push({
        id: idBase + slot * rulesPerSource + rules.length + 1,
        priority,
        action: { type: 'block' },
        condition
      });
      if (rules.length > FILTER_LIMITS.maxRules) throw new Error(`Filter source exceeds the ${FILTER_LIMITS.maxRules}-rule limit.`);
    }
  }
  return rules;
}

export function isValidStoredFilterRule(rule, slot, { idBase = 2_000_000, rulesPerSource = 500 } = {}) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= FILTER_LIMITS.maxSources) return false;
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return false;
  if (Object.keys(rule).some((key) => !['id', 'priority', 'action', 'condition'].includes(key))) return false;
  const minId = idBase + slot * rulesPerSource + 1;
  const maxId = idBase + (slot + 1) * rulesPerSource;
  if (!Number.isInteger(rule.id) || rule.id < minId || rule.id > maxId) return false;
  if (rule.priority !== 20 || !rule.action || typeof rule.action !== 'object' || Array.isArray(rule.action) || rule.action.type !== 'block' || Object.keys(rule.action).some((key) => key !== 'type')) return false;
  const condition = rule.condition;
  if (!condition || !Array.isArray(condition.requestDomains) || condition.requestDomains.length < 1 || condition.requestDomains.length > FILTER_LIMITS.domainsPerRule) return false;
  if (Object.keys(condition).some((key) => !['requestDomains', 'resourceTypes', 'domainType'].includes(key))) return false;
  if (condition.requestDomains.some((domain) => canonicalFilterDomain(domain) !== domain)) return false;
  if (condition.resourceTypes !== undefined && (!Array.isArray(condition.resourceTypes) || !condition.resourceTypes.length || condition.resourceTypes.some((type) => !DNR_RESOURCE_TYPES.has(type)) || new Set(condition.resourceTypes).size !== condition.resourceTypes.length)) return false;
  if (new Set(condition.requestDomains).size !== condition.requestDomains.length) return false;
  if (condition.domainType !== undefined && condition.domainType !== 'thirdParty') return false;
  return true;
}
