const UNSUPPORTED_CSS = /:contains\(|:has-text\(|:matches-css\(|:matches-attr\(|:matches-prop\(|:xpath\(|:upward\(|:remove\b|:style\(/i;

export function isSafeCosmeticSelector(selector) {
  return typeof selector === 'string'
    && selector.length > 0
    && selector.length <= 600
    && !/[{};]/.test(selector)
    && !/url\s*\(|expression\s*\(/i.test(selector)
    && !UNSUPPORTED_CSS.test(selector);
}

function add(map, key, selector) {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(selector);
}

function toRecord(map) {
  return Object.fromEntries([...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, values]) => [key, [...values].sort()]));
}

export function buildCosmeticCatalog(parsedLists) {
  const generic = new Set();
  const globalExceptions = new Set();
  const genericExclusions = new Map();
  const domainSelectors = new Map();
  const domainExclusions = new Map();
  const stats = {
    parsed: 0,
    enforced: 0,
    skippedProcedural: 0,
    skippedAdvanced: 0,
    invalidSelectors: 0,
    invalidLines: 0
  };

  for (const parsed of parsedLists) {
    for (const entry of parsed.entries) {
      if (entry.type === 'procedural-cosmetic' || entry.type === 'cosmetic-exception-procedural'
        || entry.type === 'scriptlet' || entry.type === 'style' || entry.type === 'html-filtering') {
        stats.skippedAdvanced += 1;
        continue;
      }
      if (entry.type === 'invalid') {
        stats.invalidLines += 1;
        continue;
      }
      if (entry.type !== 'cosmetic' && entry.type !== 'cosmetic-exception') continue;
      stats.parsed += 1;
      const selector = entry.selector;
      if (!isSafeCosmeticSelector(selector)) {
        stats.invalidSelectors += 1;
        continue;
      }
      const domains = entry.domains || { included: [], excluded: [] };
      const included = Array.isArray(domains.included) ? domains.included : [];
      const excluded = Array.isArray(domains.excluded) ? domains.excluded : [];
      if (entry.type === 'cosmetic-exception') {
        if (!included.length && !excluded.length) {
          globalExceptions.add(selector);
        } else {
          for (const domain of included) add(domainExclusions, domain, selector);
          for (const domain of excluded) add(genericExclusions, domain, selector);
        }
        stats.enforced += 1;
        continue;
      }
      if (included.length) {
        for (const domain of included) add(domainSelectors, domain, selector);
      } else {
        generic.add(selector);
      }
      for (const domain of excluded) add(genericExclusions, domain, selector);
      stats.enforced += 1;
    }
  }

  return {
    version: 1,
    generic: [...generic].sort(),
    globalExceptions: [...globalExceptions].sort(),
    genericExclusions: toRecord(genericExclusions),
    domainSelectors: toRecord(domainSelectors),
    domainExclusions: toRecord(domainExclusions),
    stats
  };
}
