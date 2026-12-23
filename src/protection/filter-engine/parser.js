import { canonicalFilterDomain } from '../filter-parser.js';

export const FILTER_ENGINE_LIMITS = Object.freeze({
  maxBytes: 5 * 1024 * 1024,
  maxLines: 250_000,
  maxLineLength: 4_096,
  maxEntries: 100_000,
  maxDomains: 100_000
});

const RESOURCE_TYPES = Object.freeze({
  document: 'main_frame',
  main_frame: 'main_frame',
  subdocument: 'sub_frame',
  sub_frame: 'sub_frame',
  script: 'script',
  image: 'image',
  stylesheet: 'stylesheet',
  css: 'stylesheet',
  xmlhttprequest: 'xmlhttprequest',
  xhr: 'xmlhttprequest',
  fetch: 'xmlhttprequest',
  font: 'font',
  media: 'media',
  object: 'object',
  ping: 'ping',
  websocket: 'websocket',
  other: 'other'
});

const REQUEST_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'CONNECT', 'OPTIONS', 'TRACE', 'PATCH']);

const ADVANCED_MODIFIERS = new Set([
  'redirect', 'redirect-rule', 'removeparam', 'csp', 'header', 'replace',
  'permissions', 'redirect-rule', 'rewrite', 'urltransform'
]);

const KNOWN_NON_DNR_OPTIONS = new Set([
  'popup', 'popunder', 'webrtc', 'document', 'elemhide', 'generichide',
  'specifichide', 'genericblock', 'jsinject', 'extension', 'content',
  'empty', 'mp4', 'object-subrequest', 'inline-script', 'strict1p',
  'strict3p', 'all', 'badfilter', 'important', 'match-case',
  'third-party', '3p', 'first-party', '1p', 'domain', 'from', 'to',
  'denyallow', 'method', 'sitekey', 'ipaddress', 'url', 'app'
]);

function splitOutsideQuotes(value, delimiter = ',') {
  const output = [];
  let current = '';
  let quote = '';
  let escaped = false;
  for (const char of value) {
    if (escaped) { current += char; escaped = false; continue; }
    if (char === '\\') { current += char; escaped = true; continue; }
    if ((char === '"' || char === "'") && (!quote || quote === char)) {
      quote = quote ? '' : char;
      current += char;
      continue;
    }
    if (char === delimiter && !quote) { output.push(current.trim()); current = ''; }
    else current += char;
  }
  output.push(current.trim());
  return output.filter(Boolean);
}

function splitPatternAndOptions(line) {
  if (line.startsWith('/') && line.lastIndexOf('/') > 0) {
    const close = line.lastIndexOf('/');
    if (close === line.length - 1) return { pattern: line, rawOptions: '' };
    if (line[close + 1] === '$') return { pattern: line.slice(0, close + 1), rawOptions: line.slice(close + 2) };
  }
  const separator = line.indexOf('$');
  return separator < 0
    ? { pattern: line, rawOptions: '' }
    : { pattern: line.slice(0, separator), rawOptions: line.slice(separator + 1) };
}

function parseDomainConditions(rawValue) {
  const included = [];
  const excluded = [];
  for (const item of String(rawValue ?? '').split(/[|,]/).filter(Boolean)) {
    const deny = item.startsWith('~');
    const domain = canonicalFilterDomain(deny ? item.slice(1) : item);
    if (!domain) return { valid: false, included: [], excluded: [] };
    (deny ? excluded : included).push(domain);
  }
  return {
    valid: included.length + excluded.length > 0,
    included: [...new Set(included)].sort(),
    excluded: [...new Set(excluded)].sort()
  };
}

function parseOptions(rawOptions) {
  const options = {
    includedResourceTypes: [],
    excludedResourceTypes: [],
    thirdParty: null,
    matchCase: false,
    important: false,
    domains: { included: [], excluded: [] },
    destinations: { included: [], excluded: [] },
    methods: { included: [], excluded: [] },
    advancedModifiers: [],
    unsupportedOptions: [],
    flags: []
  };
  const seen = new Set();
  let hasDenyallow = false;
  for (const rawToken of splitOutsideQuotes(rawOptions)) {
    const token = rawToken.trim();
    if (!token) continue;
    const equals = token.indexOf('=');
    const rawName = equals < 0 ? token : token.slice(0, equals);
    const rawValue = equals < 0 ? '' : token.slice(equals + 1);
    const negated = rawName.startsWith('~');
    const name = (negated ? rawName.slice(1) : rawName).toLowerCase();
    const value = rawValue.trim();
    if (!name) { options.unsupportedOptions.push(token); continue; }
    const duplicateKey = `${negated ? '~' : ''}${name}=${value}`;
    if (seen.has(duplicateKey)) continue;
    seen.add(duplicateKey);

    if (Object.hasOwn(RESOURCE_TYPES, name)) {
      const type = RESOURCE_TYPES[name];
      (negated ? options.excludedResourceTypes : options.includedResourceTypes).push(type);
      continue;
    }
    if (name === 'third-party' || name === '3p' || name === 'first-party' || name === '1p') {
      const isThirdParty = name === 'third-party' || name === '3p';
      options.thirdParty = negated ? !isThirdParty : isThirdParty;
      continue;
    }
    if (name === 'match-case' && !negated) { options.matchCase = true; continue; }
    if (name === 'important' && !negated) { options.important = true; continue; }
    if (name === 'domain' || name === 'from' || name === 'denyallow' || name === 'to') {
      if (negated || !value) { options.unsupportedOptions.push(token); continue; }
      const parsed = parseDomainConditions(value);
      if (!parsed.valid) { options.unsupportedOptions.push(token); continue; }
      if (name === 'to') {
        options.destinations.included.push(...parsed.included);
        options.destinations.excluded.push(...parsed.excluded);
      } else if (name === 'denyallow') {
        if (parsed.excluded.length) { options.unsupportedOptions.push(token); continue; }
        hasDenyallow = true;
        options.destinations.excluded.push(...parsed.included);
      } else {
        options.domains.included.push(...parsed.included);
        options.domains.excluded.push(...parsed.excluded);
      }
      continue;
    }
    if (name === 'method') {
      if (negated || !value) { options.unsupportedOptions.push(token); continue; }
      const values = value.split('|');
      const methods = { included: [], excluded: [] };
      let valid = true;
      for (const item of values) {
        const excluded = item.startsWith('~');
        const method = (excluded ? item.slice(1) : item).toUpperCase();
        if (!REQUEST_METHODS.has(method)) { valid = false; break; }
        methods[excluded ? 'excluded' : 'included'].push(method);
      }
      if (!valid || !values.length) { options.unsupportedOptions.push(token); continue; }
      options.methods.included.push(...methods.included);
      options.methods.excluded.push(...methods.excluded);
      continue;
    }
    if (ADVANCED_MODIFIERS.has(name)) {
      options.advancedModifiers.push({ name, value, negated });
      continue;
    }
    if (name === 'badfilter') { options.flags.push('badfilter'); continue; }
    if (KNOWN_NON_DNR_OPTIONS.has(name)) {
      options.flags.push(negated ? `~${name}` : name);
      if (['popup', 'popunder', 'webrtc', 'inline-script', 'strict1p', 'strict3p', 'object-subrequest', 'ipaddress', 'sitekey', 'app', 'url'].includes(name)) {
        options.unsupportedOptions.push(token);
      }
      continue;
    }
    options.unsupportedOptions.push(token);
  }

  for (const key of ['includedResourceTypes', 'excludedResourceTypes']) options[key] = [...new Set(options[key])].sort();
  options.domains.included = [...new Set(options.domains.included)].sort();
  options.domains.excluded = [...new Set(options.domains.excluded)].sort();
  options.destinations.included = [...new Set(options.destinations.included)].sort();
  options.destinations.excluded = [...new Set(options.destinations.excluded)].sort();
  options.methods.included = [...new Set(options.methods.included)].sort();
  options.methods.excluded = [...new Set(options.methods.excluded)].sort();
  if (hasDenyallow && options.domains.included.length === 0) {
    options.unsupportedOptions.push('denyallow-requires-domain-context');
  }
  options.advancedModifiers.sort((a, b) => a.name.localeCompare(b.name));
  options.unsupportedOptions = [...new Set(options.unsupportedOptions)].sort();
  options.flags = [...new Set(options.flags)].sort();
  return options;
}

function parseCosmeticLine(line, lineNumber) {
  const separators = [
    ['#@?#', 'cosmetic-exception-procedural'],
    ['#?#', 'procedural-cosmetic'],
    ['#$#', 'style'],
    ['#%#', 'html-filtering'],
    ['#@#', 'cosmetic-exception'],
    ['##', 'cosmetic']
  ];
  for (const [separator, type] of separators) {
    const index = line.indexOf(separator);
    if (index < 0) continue;
    const rawDomains = line.slice(0, index).trim();
    const selector = line.slice(index + separator.length).trim();
    if (!selector) return { type: 'invalid', lineNumber, raw: line, reason: 'empty-selector' };
    const conditions = rawDomains ? parseDomainConditions(rawDomains) : { valid: true, included: [], excluded: [] };
    if (!conditions.valid) return { type: 'invalid', lineNumber, raw: line, reason: 'invalid-domain-condition' };
    if (type === 'cosmetic' && /^\+js\(/i.test(selector)) {
      const match = /^\+js\(([^,()\s]+)(?:,(.*))?\)$/.exec(selector);
      if (!match) return { type: 'invalid', lineNumber, raw: line, reason: 'invalid-scriptlet-syntax' };
      return { type: 'scriptlet', lineNumber, raw: line, name: match[1], args: match[2] ? splitOutsideQuotes(match[2]) : [], domains: conditions, parsed: true };
    }
    if (type === 'cosmetic' && /:has-text\(|:contains\(|:matches-css\(|:xpath\(/i.test(selector)) {
      return { type: 'procedural-cosmetic', lineNumber, raw: line, selector, domains: conditions, parsed: true };
    }
    return { type, lineNumber, raw: line, selector, domains: conditions, parsed: true };
  }
  return null;
}

function parseHostsLine(line, lineNumber) {
  const withoutComment = line.split(/\s+#/, 1)[0].trim();
  const parts = withoutComment.split(/\s+/);
  if (parts.length < 2 || !/^(?:0\.0\.0\.0|127\.0\.0\.1|0{1,4}(?::0{1,4}){2,7}|::1)$/i.test(parts[0])) return null;
  const domains = [];
  const invalidDomains = [];
  for (const raw of parts.slice(1)) {
    const domain = canonicalFilterDomain(raw);
    if (domain) domains.push(domain);
    else invalidDomains.push(raw);
  }
  if (!domains.length) return { type: 'invalid', lineNumber, raw: line, reason: 'no-valid-hosts-entry' };
  return {
    type: 'hosts', lineNumber, raw: line,
    pattern: domains.length === 1 ? `||${domains[0]}^` : null,
    domains: [...new Set(domains)].sort(),
    invalidDomains,
    options: parseOptions('')
  };
}

function parseNetworkLine(line, lineNumber) {
  const exception = line.startsWith('@@');
  const body = exception ? line.slice(2) : line;
  const { pattern, rawOptions } = splitPatternAndOptions(body);
  if (!pattern) return { type: 'invalid', lineNumber, raw: line, reason: 'empty-network-pattern' };
  const patternType = pattern.startsWith('/') && pattern.endsWith('/') ? 'regex' : 'url';
  if (patternType === 'url' && /[\r\n\0]/.test(pattern)) return { type: 'invalid', lineNumber, raw: line, reason: 'control-character-in-pattern' };
  const options = parseOptions(rawOptions);
  return {
    type: exception ? 'network-exception' : 'network',
    lineNumber,
    raw: line,
    pattern,
    patternType,
    options,
    parsed: true
  };
}

function parseLine(raw, lineNumber) {
  const line = raw.trim();
  if (!line) return { type: 'blank', lineNumber };
  if (/^\[.*\]$/.test(line)) return { type: 'metadata', lineNumber, raw: line };
  if (/^!\s*#(?:if|else|endif|include)\b/i.test(line)) return { type: 'conditional-directive', lineNumber, raw: line, directive: line.match(/^!\s*#([a-z]+)/i)?.[1]?.toLowerCase() ?? 'unknown' };
  const cosmetic = parseCosmeticLine(line, lineNumber);
  if (cosmetic) return cosmetic;
  if (line.startsWith('!') || line.startsWith('#')) return { type: 'comment', lineNumber };
  const hosts = parseHostsLine(line, lineNumber);
  if (hosts) return hosts;
  if (line.startsWith('@@') || line.startsWith('||') || line.startsWith('|') || line.startsWith('/') || line.includes('*') || line.includes('^') || line.includes('$')) {
    return parseNetworkLine(line, lineNumber);
  }
  const bareDomain = canonicalFilterDomain(line);
  if (bareDomain) {
    return parseNetworkLine(`||${bareDomain}^`, lineNumber);
  }
  // ABP-compatible network patterns may be plain substrings without wildcard or separators.
  if (!/[\s\r\n\0]/.test(line)) return parseNetworkLine(line, lineNumber);
  return { type: 'unsupported', lineNumber, raw: line, reason: 'unrecognized-filter-syntax' };
}

function parseMetadata(lines) {
  const metadata = {};
  const patterns = [
    ['title', /^!\s*Title:\s*(.+)$/i],
    ['version', /^!\s*Version:\s*(.+)$/i],
    ['homepage', /^!\s*Homepage:\s*(.+)$/i],
    ['expires', /^!\s*Expires:\s*(.+)$/i],
    ['license', /^!\s*(?:License|Licence):\s*(.+)$/i],
    ['lastModified', /^!\s*Last modified:\s*(.+)$/i]
  ];
  for (const line of lines.slice(0, 100)) {
    for (const [key, regex] of patterns) {
      const match = regex.exec(line.trim());
      if (match && metadata[key] === undefined) metadata[key] = match[1].trim().slice(0, 300);
    }
  }
  return metadata;
}

export function parseFilterList(text, { sourceId = 'local-list' } = {}) {
  if (typeof text !== 'string') throw new TypeError('Filter list must be UTF-8 text.');
  const byteLength = new TextEncoder().encode(text).byteLength;
  if (byteLength > FILTER_ENGINE_LIMITS.maxBytes) throw new Error(`Filter list exceeds ${FILTER_ENGINE_LIMITS.maxBytes} bytes.`);
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > FILTER_ENGINE_LIMITS.maxLines) throw new Error(`Filter list exceeds ${FILTER_ENGINE_LIMITS.maxLines} lines.`);

  const entries = [];
  const stats = {
    totalLines: lines.length, blank: 0, comments: 0, metadata: 0,
    conditionalDirectives: 0, conditionalContent: 0, hosts: 0, network: 0, networkExceptions: 0,
    cosmetic: 0, cosmeticExceptions: 0, proceduralCosmetic: 0,
    styles: 0, htmlFiltering: 0, scriptlets: 0, unsupported: 0, invalid: 0,
    domains: 0, unsupportedOptions: 0, advancedModifiers: 0
  };
  const allDomains = new Set();

  const conditionalStack = [];
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const lineNumber = index + 1;
    if (raw.length > FILTER_ENGINE_LIMITS.maxLineLength) {
      stats.invalid += 1;
      entries.push({ type: 'invalid', lineNumber, reason: 'line-too-long' });
      continue;
    }
    const trimmed = raw.trim();
    const directive = /^!\s*#(if|else|endif|include)\b(.*)$/i.exec(trimmed);
    if (directive) {
      const command = directive[1].toLowerCase();
      if (command === 'if') {
        if (!directive[2].trim()) {
          entries.push({ type: 'invalid', lineNumber, raw, reason: 'empty-conditional-expression' });
          stats.invalid += 1;
          // Fail closed: do not compile lines whose conditional environment is malformed.
          conditionalStack.push({ lineNumber, expression: '', elseSeen: false, invalid: true });
          continue;
        }
        conditionalStack.push({ lineNumber, expression: directive[2].trim(), elseSeen: false });
      } else if (command === 'else' && conditionalStack.length === 0) {
        entries.push({ type: 'invalid', lineNumber, raw, reason: 'unmatched-conditional-else' });
        stats.invalid += 1;
        continue;
      } else if (command === 'else' && conditionalStack.at(-1).elseSeen) {
        entries.push({ type: 'invalid', lineNumber, raw, reason: 'duplicate-conditional-else' });
        stats.invalid += 1;
        continue;
      } else if (command === 'else') conditionalStack.at(-1).elseSeen = true;
      else if (command === 'endif' && conditionalStack.length === 0) {
        entries.push({ type: 'invalid', lineNumber, raw, reason: 'unmatched-conditional-endif' });
        stats.invalid += 1;
        continue;
      } else if (command === 'endif') conditionalStack.pop();
      const directiveEntry = { type: command === 'include' ? 'unsupported' : 'conditional-directive', lineNumber, raw, directive: command, reason: command === 'include' ? 'remote-include-not-resolved' : undefined };
      entries.push(directiveEntry);
      const statKey = command === 'include' ? 'unsupported' : 'conditionalDirectives';
      stats[statKey] += 1;
      continue;
    }
    if (conditionalStack.length > 0) {
      entries.push({ type: 'conditional-content', lineNumber, raw, depth: conditionalStack.length });
      stats.conditionalContent += 1;
      continue;
    }
    const entry = parseLine(raw, lineNumber);
    entries.push(entry);
    const statKey = ({
      blank: 'blank', comment: 'comments', metadata: 'metadata',
      'conditional-directive': 'conditionalDirectives', 'conditional-content': 'conditionalContent', hosts: 'hosts',
      network: 'network', 'network-exception': 'networkExceptions',
      cosmetic: 'cosmetic', 'cosmetic-exception': 'cosmeticExceptions',
      'procedural-cosmetic': 'proceduralCosmetic',
      'cosmetic-exception-procedural': 'proceduralCosmetic',
      style: 'styles', 'html-filtering': 'htmlFiltering', scriptlet: 'scriptlets',
      unsupported: 'unsupported', invalid: 'invalid'
    })[entry.type];
    if (statKey) stats[statKey] += 1;
    if (entry.type === 'hosts') for (const domain of entry.domains) allDomains.add(domain);
    if (entry.type === 'network' || entry.type === 'network-exception') {
      const match = /^\|\|([a-z0-9.-]+)(?:\^|\/|:|\?|$)/i.exec(entry.pattern);
      if (match) { const domain = canonicalFilterDomain(match[1]); if (domain) allDomains.add(domain); }
      else if (entry.pattern.startsWith('|http')) {
        try { const domain = canonicalFilterDomain(new URL(entry.pattern.replace(/^\|/, '').replace(/\|$/, '')).hostname); if (domain) allDomains.add(domain); } catch { /* Non-absolute or partial URL patterns are not domain metadata. */ }
      }
    }
    if (['cosmetic', 'cosmetic-exception', 'procedural-cosmetic', 'style', 'html-filtering', 'scriptlet'].includes(entry.type)) {
      for (const domain of [...entry.domains.included, ...entry.domains.excluded]) allDomains.add(domain);
    }
    if (entry.options) {
      for (const domain of [...entry.options.domains.included, ...entry.options.domains.excluded, ...entry.options.destinations.included, ...entry.options.destinations.excluded]) allDomains.add(domain);
      stats.unsupportedOptions += entry.options.unsupportedOptions.length;
      stats.advancedModifiers += entry.options.advancedModifiers.length;
    }
    if (allDomains.size > FILTER_ENGINE_LIMITS.maxDomains) throw new Error(`Filter list exceeds ${FILTER_ENGINE_LIMITS.maxDomains} unique domains.`);
    if (entries.length > FILTER_ENGINE_LIMITS.maxEntries) throw new Error(`Filter list exceeds ${FILTER_ENGINE_LIMITS.maxEntries} entries.`);
  }

  for (const unmatched of conditionalStack) {
    entries.push({ type: 'invalid', lineNumber: unmatched.lineNumber, reason: 'unterminated-conditional-if' });
    stats.invalid += 1;
  }
  stats.domains = allDomains.size;
  const compatibility = classifyFilterCompatibility(entries);
  return {
    engineVersion: 1,
    sourceId: String(sourceId).slice(0, 120),
    metadata: parseMetadata(lines),
    entries,
    stats,
    compatibility
  };
}

export function classifyFilterCompatibility(entries) {
  const byKind = {
    networkDnrCandidate: 0,
    networkNeedsAdvancedCompiler: 0,
    cosmeticNeedsRenderer: 0,
    proceduralNeedsRenderer: 0,
    scriptletNeedsBundledResource: 0,
    styleNeedsRenderer: 0,
    htmlFilteringNotSupported: 0,
    ignoredOrMetadata: 0,
    unsupportedOrInvalid: 0
  };
  for (const entry of entries) {
    if (entry.type === 'network' || entry.type === 'network-exception') {
      if (entry.patternType !== 'url' || entry.options.unsupportedOptions.length || entry.options.advancedModifiers.length) byKind.networkNeedsAdvancedCompiler += 1;
      else byKind.networkDnrCandidate += 1;
    } else if (entry.type === 'hosts') byKind.networkDnrCandidate += entry.domains.length;
    else if (entry.type === 'cosmetic' || entry.type === 'cosmetic-exception') byKind.cosmeticNeedsRenderer += 1;
    else if (entry.type === 'procedural-cosmetic' || entry.type === 'cosmetic-exception-procedural') byKind.proceduralNeedsRenderer += 1;
    else if (entry.type === 'scriptlet') byKind.scriptletNeedsBundledResource += 1;
    else if (entry.type === 'style') byKind.styleNeedsRenderer += 1;
    else if (entry.type === 'html-filtering') byKind.htmlFilteringNotSupported += 1;
    else if (['blank', 'comment', 'metadata', 'conditional-directive', 'conditional-content'].includes(entry.type)) byKind.ignoredOrMetadata += 1;
    else byKind.unsupportedOrInvalid += 1;
  }
  return byKind;
}
