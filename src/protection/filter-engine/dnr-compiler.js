const DNR_RESOURCE_TYPES = new Set([
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'media', 'websocket', 'other'
]);

function badfilterKey(entry) {
  const options = { ...entry.options, flags: entry.options.flags.filter((flag) => flag !== 'badfilter') };
  return JSON.stringify([entry.pattern, entry.patternType, entry.type === 'network-exception', options]);
}

function makeCondition(entry) {
  const condition = { urlFilter: entry.pattern };
  const options = entry.options;
  if (options.includedResourceTypes.length) condition.resourceTypes = options.includedResourceTypes;
  if (options.excludedResourceTypes.length) condition.excludedResourceTypes = options.excludedResourceTypes;
  if (options.thirdParty !== null) condition.domainType = options.thirdParty ? 'thirdParty' : 'firstParty';
  if (options.domains.included.length) condition.initiatorDomains = options.domains.included;
  if (options.domains.excluded.length) condition.excludedInitiatorDomains = options.domains.excluded;
  if (options.destinations.included.length) condition.requestDomains = options.destinations.included;
  if (options.destinations.excluded.length) condition.excludedRequestDomains = options.destinations.excluded;
  if (options.methods.included.length) condition.requestMethods = options.methods.included.map((method) => method.toLowerCase());
  if (options.methods.excluded.length) condition.excludedRequestMethods = options.methods.excluded.map((method) => method.toLowerCase());
  if (options.matchCase) condition.isUrlFilterCaseSensitive = true;
  return condition;
}

function validateCondition(condition) {
  if (!condition.urlFilter || condition.urlFilter.length > 2_000) return 'url-filter-too-long-or-empty';
  for (const key of ['resourceTypes', 'excludedResourceTypes']) {
    if (condition[key] && condition[key].some((type) => !DNR_RESOURCE_TYPES.has(type))) return `unsupported-${key}`;
    if (condition[key] && condition[key].length === 0) return `empty-${key}`;
  }
  if (condition.resourceTypes && condition.excludedResourceTypes && condition.resourceTypes.some((type) => condition.excludedResourceTypes.includes(type))) return 'overlapping-resource-types';
  if (condition.initiatorDomains && condition.initiatorDomains.some((domain) => condition.excludedInitiatorDomains?.includes(domain))) return 'overlapping-initiator-domains';
  if (condition.requestDomains && condition.requestDomains.some((domain) => condition.excludedRequestDomains?.includes(domain))) return 'overlapping-request-domains';
  if (condition.requestMethods && condition.excludedRequestMethods) return 'conflicting-request-method-conditions';
  return null;
}

export function compileFilterListToDnr(parsed, {
  firstId = 3_000_001,
  maxRules = 25_000,
  normalPriority = 100,
  exceptionPriority = 200,
  importantPriority = 300
} = {}) {
  if (!parsed || !Array.isArray(parsed.entries)) throw new TypeError('A parsed filter list is required.');
  if (!Number.isInteger(firstId) || firstId < 1) throw new Error('firstId must be a positive integer.');
  if (!Number.isInteger(maxRules) || maxRules < 1 || maxRules > 30_000) throw new Error('maxRules must be between 1 and 30000.');

  const disabled = new Set(parsed.entries
    .filter((entry) => ['network', 'network-exception'].includes(entry.type) && entry.options?.flags?.includes('badfilter'))
    .map(badfilterKey));
  const rules = [];
  const diagnostics = [];
  const counts = { compiled: 0, skippedCosmetic: 0, skippedAdvanced: 0, skippedUnsupported: 0, disabledByBadfilter: 0, invalid: 0 };

  for (const entry of parsed.entries) {
    if (entry.type === 'hosts') {
      for (const domain of entry.domains) {
        if (rules.length >= maxRules) throw new Error(`Compiled rule count exceeds the ${maxRules}-rule limit.`);
        rules.push({
          id: firstId + rules.length,
          priority: normalPriority,
          action: { type: 'block' },
          condition: { urlFilter: `||${domain}^` }
        });
        counts.compiled += 1;
      }
      continue;
    }
    if (entry.type === 'cosmetic' || entry.type === 'cosmetic-exception' || entry.type === 'procedural-cosmetic' || entry.type === 'cosmetic-exception-procedural' || entry.type === 'style' || entry.type === 'html-filtering' || entry.type === 'scriptlet') {
      counts.skippedCosmetic += 1;
      diagnostics.push({ lineNumber: entry.lineNumber, status: 'parsed-not-enforced', reason: `${entry.type}-requires-separate-engine` });
      continue;
    }
    if (entry.type === 'unsupported') {
      counts.skippedUnsupported += 1;
      diagnostics.push({ lineNumber: entry.lineNumber, status: 'unsupported', reason: entry.reason });
      continue;
    }
    if (entry.type === 'invalid') {
      counts.invalid += 1;
      diagnostics.push({ lineNumber: entry.lineNumber, status: 'invalid', reason: entry.reason });
      continue;
    }
    if (entry.type !== 'network' && entry.type !== 'network-exception') continue;

    if (entry.options.flags.includes('badfilter')) {
      diagnostics.push({ lineNumber: entry.lineNumber, status: 'badfilter-directive' });
      continue;
    }
    if (disabled.has(badfilterKey(entry))) {
      counts.disabledByBadfilter += 1;
      diagnostics.push({ lineNumber: entry.lineNumber, status: 'disabled-by-badfilter' });
      continue;
    }
    if (entry.patternType !== 'url') {
      counts.skippedUnsupported += 1;
      diagnostics.push({ lineNumber: entry.lineNumber, status: 'unsupported', reason: 'regex-pattern-not-compiled-in-this-build' });
      continue;
    }
    if (entry.options.unsupportedOptions.length) {
      counts.skippedUnsupported += 1;
      diagnostics.push({ lineNumber: entry.lineNumber, status: 'unsupported', reason: 'unsupported-options', details: entry.options.unsupportedOptions });
      continue;
    }
    if (entry.options.advancedModifiers.length) {
      counts.skippedAdvanced += 1;
      diagnostics.push({ lineNumber: entry.lineNumber, status: 'parsed-not-enforced', reason: 'advanced-modifier-needs-specialized-compiler', details: entry.options.advancedModifiers.map((modifier) => modifier.name) });
      continue;
    }

    const condition = makeCondition(entry);
    const invalidReason = validateCondition(condition);
    if (invalidReason) {
      counts.skippedUnsupported += 1;
      diagnostics.push({ lineNumber: entry.lineNumber, status: 'unsupported', reason: invalidReason });
      continue;
    }
    if (rules.length >= maxRules) throw new Error(`Compiled rule count exceeds the ${maxRules}-rule limit.`);
    const exception = entry.type === 'network-exception';
    const priority = entry.options.important
      ? importantPriority
      : exception ? exceptionPriority : normalPriority;
    rules.push({
      id: firstId + rules.length,
      priority,
      action: { type: exception ? 'allow' : 'block' },
      condition
    });
    counts.compiled += 1;
    diagnostics.push({ lineNumber: entry.lineNumber, status: 'compiled', action: exception ? 'allow' : 'block' });
  }

  return {
    rules,
    diagnostics,
    counts,
    summary: {
      parsedEntries: parsed.entries.length,
      compiledRules: rules.length,
      skippedEntries: diagnostics.filter((item) => item.status !== 'compiled').length
    }
  };
}
