import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FILTER_ENGINE_LIMITS,
  parseFilterList,
  classifyFilterCompatibility
} from '../src/protection/filter-engine/parser.js';
import { compileFilterListToDnr } from '../src/protection/filter-engine/dnr-compiler.js';

const findEntry = (parsed, type) => parsed.entries.find((entry) => entry.type === type);

test('parses list metadata, hosts lines and bare host entries', () => {
  const parsed = parseFilterList([
    '! Title: Sample list',
    '! Version: 20261223',
    '! Homepage: https://filters.example/list',
    '! License: MIT',
    '[Adblock Plus 2.0]',
    '0.0.0.0 ads.example.com tracker.example.net',
    '127.0.0.1 pixel.example.org',
    'bare.example.com'
  ].join('\n'));
  assert.equal(parsed.metadata.title, 'Sample list');
  assert.equal(parsed.metadata.version, '20261223');
  assert.equal(parsed.metadata.license, 'MIT');
  assert.equal(parsed.stats.hosts, 2);
  assert.equal(parsed.stats.network, 1);
  assert.equal(parsed.stats.domains, 4);
  assert.deepEqual(findEntry(parsed, 'hosts').domains, ['ads.example.com', 'tracker.example.net']);
});

test('parses network patterns and common resource/party modifiers', () => {
  const parsed = parseFilterList([
    '||ads.example.com^$script,third-party',
    '|https://cdn.example.com/ads/banner.js|$script,match-case',
    '*/tracking/pixel?$image,ping,~third-party'
  ].join('\n'));
  assert.equal(parsed.stats.network, 3);
  const [domainRule, exactRule, pathRule] = parsed.entries;
  assert.equal(domainRule.pattern, '||ads.example.com^');
  assert.deepEqual(domainRule.options.includedResourceTypes, ['script']);
  assert.equal(domainRule.options.thirdParty, true);
  assert.equal(exactRule.options.matchCase, true);
  assert.equal(pathRule.options.thirdParty, false);
  assert.deepEqual(pathRule.options.includedResourceTypes, ['image', 'ping']);
});

test('parses network exception rules and domain scoping', () => {
  const parsed = parseFilterList('@@||cdn.example.net^$script,domain=publisher.example.com|~safe.publisher.example.com');
  const entry = findEntry(parsed, 'network-exception');
  assert.ok(entry);
  assert.deepEqual(entry.options.domains.included, ['publisher.example.com']);
  assert.deepEqual(entry.options.domains.excluded, ['safe.publisher.example.com']);
});

test('parses destination, method and denyallow conditions', () => {
  const parsed = parseFilterList('||api.example.net^$xmlhttprequest,from=publisher.example.com,to=api.example.net|~cdn.api.example.net,method=GET|POST,denyallow=trusted.example.com');
  const entry = findEntry(parsed, 'network');
  assert.deepEqual(entry.options.domains.included, ['publisher.example.com']);
  assert.ok(entry.options.destinations.excluded.includes('trusted.example.com'));
  assert.deepEqual(entry.options.destinations.included, ['api.example.net']);
  assert.ok(entry.options.destinations.excluded.includes('cdn.api.example.net'));
  assert.deepEqual(entry.options.methods.included, ['GET', 'POST']);
});

test('parses plain substring network patterns without requiring ABP delimiters', () => {
  const parsed = parseFilterList('adserver');
  assert.equal(parsed.stats.network, 1);
  assert.equal(parsed.entries[0].pattern, 'adserver');
  const compiled = compileFilterListToDnr(parsed);
  assert.equal(compiled.rules.length, 1);
  assert.equal(compiled.rules[0].condition.urlFilter, 'adserver');
});

test('parses method exclusions and compiles them as excluded request methods', () => {
  const parsed = parseFilterList('||api.example.net^$method=~POST|~PUT');
  assert.deepEqual(parsed.entries[0].options.methods.excluded, ['POST', 'PUT']);
  const compiled = compileFilterListToDnr(parsed);
  assert.deepEqual(compiled.rules[0].condition.excludedRequestMethods, ['post', 'put']);
});

test('rejects mixed included and excluded methods as unsupported DNR conditions', () => {
  const parsed = parseFilterList('||api.example.net^$method=GET|~POST');
  const compiled = compileFilterListToDnr(parsed);
  assert.equal(compiled.rules.length, 0);
  assert.equal(compiled.counts.skippedUnsupported, 1);
  assert.equal(compiled.diagnostics[0].reason, 'conflicting-request-method-conditions');
});

test('supports to= request-domain exclusions without requiring denyallow context', () => {
  const parsed = parseFilterList('||api.example.net^$to=~trusted.example.com');
  const compiled = compileFilterListToDnr(parsed);
  assert.deepEqual(compiled.rules[0].condition.excludedRequestDomains, ['trusted.example.com']);
});

test('rejects request methods outside Chrome DNR supported method names', () => {
  const parsed = parseFilterList('||api.example.net^$method=FOOBAR');
  const compiled = compileFilterListToDnr(parsed);
  assert.equal(compiled.rules.length, 0);
  assert.equal(compiled.counts.skippedUnsupported, 1);
});

test('requires domain context for uBlock denyallow conditions', () => {
  const parsed = parseFilterList('||api.example.net^$denyallow=trusted.example.com');
  const compiled = compileFilterListToDnr(parsed);
  assert.equal(compiled.rules.length, 0);
  assert.equal(compiled.counts.skippedUnsupported, 1);
  assert.ok(compiled.diagnostics[0].details.includes('denyallow-requires-domain-context'));
});

test('malformed conditional expressions fail closed until their matching endif', () => {
  const parsed = parseFilterList('!#if\n||must-not-compile.example^\n!#endif\n||always.example^');
  const compiled = compileFilterListToDnr(parsed);
  assert.equal(parsed.stats.invalid, 1);
  assert.deepEqual(compiled.rules.map((rule) => rule.condition.urlFilter), ['||always.example^']);
});

test('parses cosmetic filters, exceptions, procedural selectors and CSS style rules', () => {
  const parsed = parseFilterList([
    'news.example.com##.ad-slot',
    'news.example.com#@#.trusted-slot',
    'news.example.com#?#div:has-text(Sponsored)',
    'news.example.com#$#.promo{display:none!important}'
  ].join('\n'));
  assert.equal(parsed.stats.cosmetic, 1);
  assert.equal(parsed.stats.cosmeticExceptions, 1);
  assert.equal(parsed.stats.proceduralCosmetic, 1);
  assert.equal(parsed.stats.styles, 1);
  assert.equal(findEntry(parsed, 'cosmetic').selector, '.ad-slot');
  assert.equal(findEntry(parsed, 'cosmetic-exception').selector, '.trusted-slot');
});

test('parses global cosmetic exceptions and global style declarations', () => {
  const parsed = parseFilterList(['#@#.keep-this', '#$#.notice{display:none}'].join('\n'));
  assert.equal(parsed.stats.cosmeticExceptions, 1);
  assert.equal(parsed.stats.styles, 1);
  assert.deepEqual(findEntry(parsed, 'cosmetic-exception').domains.included, []);
});

test('parses uBlock-style scriptlet injection without executing it', () => {
  const parsed = parseFilterList('example.com##+js(abort-on-property-read, adConfig)');
  const entry = findEntry(parsed, 'scriptlet');
  assert.equal(parsed.stats.scriptlets, 1);
  assert.equal(entry.name, 'abort-on-property-read');
  assert.deepEqual(entry.args, ['adConfig']);
  assert.equal(entry.parsed, true);
});

test('parses hosts-style aliases while excluding unsafe/private domains', () => {
  const parsed = parseFilterList('0.0.0.0 ads.example.com localhost github.io co.uk');
  const entry = findEntry(parsed, 'hosts');
  assert.deepEqual(entry.domains, ['ads.example.com']);
  assert.deepEqual(entry.invalidDomains.sort(), ['co.uk', 'github.io', 'localhost']);
});

test('records advanced modifiers instead of treating them as ordinary block rules', () => {
  const parsed = parseFilterList([
    '||ads.example.com^$script,redirect=noopjs',
    '||track.example.com^$removeparam=utm_source',
    '||api.example.com^$csp=script-src none',
    '||api.example.com^$header=foo:bar'
  ].join('\n'));
  assert.equal(parsed.stats.network, 4);
  assert.equal(parsed.stats.advancedModifiers, 4);
  assert.ok(parsed.entries.every((entry) => entry.options.advancedModifiers.length === 1));
});

test('marks regex network rules as parsed but not DNR-compiled', () => {
  const parsed = parseFilterList('/^https?:\\/\\/ads\\.example\\.com\\//');
  assert.equal(parsed.entries[0].type, 'network');
  assert.equal(parsed.entries[0].patternType, 'regex');
  const result = compileFilterListToDnr(parsed);
  assert.equal(result.rules.length, 0);
  assert.equal(result.counts.skippedUnsupported, 1);
});

test('recognizes conditional directives and ignores comments/metadata', () => {
  const parsed = parseFilterList([
    '! comments',
    '!#if env_chromium',
    '||ads.example.com^',
    '!#endif',
    '[Adblock Plus 2.0]'
  ].join('\n'));
  assert.equal(parsed.stats.comments, 1);
  assert.equal(parsed.stats.conditionalDirectives, 2);
  assert.equal(parsed.stats.metadata, 1);
  assert.equal(parsed.stats.network, 0);
  assert.equal(parsed.stats.conditionalContent, 1);
});

test('does not compile either branch of conditional filter directives without evaluating the environment', () => {
  const parsed = parseFilterList([
    '!#if env_firefox',
    '||firefox-only.example.com^',
    '!#else',
    '||other-conditional.example.com^',
    '!#endif',
    '||always.example.com^'
  ].join('\n'));
  const result = compileFilterListToDnr(parsed);
  assert.equal(parsed.stats.conditionalDirectives, 3);
  assert.equal(parsed.stats.conditionalContent, 2);
  assert.deepEqual(result.rules.map((rule) => rule.condition.urlFilter), ['||always.example.com^']);
});

test('reports duplicate else directives as invalid', () => {
  const parsed = parseFilterList('!#if env_chromium\n||a.example.com^\n!#else\n||b.example.com^\n!#else\n||c.example.com^\n!#endif');
  assert.equal(parsed.stats.invalid, 1);
  assert.ok(parsed.entries.some((entry) => entry.reason === 'duplicate-conditional-else'));
});

test('reports unmatched and unterminated conditional directives as invalid', () => {
  const parsed = parseFilterList('!#endif\n!#if env_chromium\n||maybe.example.com^');
  assert.equal(parsed.stats.invalid, 2);
  assert.ok(parsed.entries.some((entry) => entry.reason === 'unmatched-conditional-endif'));
  assert.ok(parsed.entries.some((entry) => entry.reason === 'unterminated-conditional-if'));
});

test('compiles hosts entries as host-wide URL filters without inventing a third-party restriction', () => {
  const parsed = parseFilterList('0.0.0.0 ads.example.com tracker.example.net');
  const result = compileFilterListToDnr(parsed);
  assert.equal(result.rules.length, 2);
  assert.deepEqual(result.rules.map((rule) => rule.condition.urlFilter), ['||ads.example.com^', '||tracker.example.net^']);
  assert.ok(result.rules.every((rule) => rule.condition.domainType === undefined));
});

test('compiles URL filters into DNR block and allow rules with mapped options', () => {
  const parsed = parseFilterList([
    '||ads.example.com^$script,third-party',
    '@@||cdn.example.com^$script,domain=publisher.example.com|~safe.publisher.example.com',
    '||api.example.com^$xmlhttprequest,from=app.example.com,to=api.example.com,method=GET|POST,match-case'
  ].join('\n'));
  const result = compileFilterListToDnr(parsed, { firstId: 900 });
  assert.equal(result.rules.length, 3);
  assert.equal(result.rules[0].id, 900);
  assert.deepEqual(result.rules[0].condition.resourceTypes, ['script']);
  assert.equal(result.rules[0].condition.domainType, 'thirdParty');
  assert.equal(result.rules[1].action.type, 'allow');
  assert.ok(result.rules[1].priority > result.rules[0].priority);
  assert.deepEqual(result.rules[1].condition.initiatorDomains, ['publisher.example.com']);
  assert.deepEqual(result.rules[1].condition.excludedInitiatorDomains, ['safe.publisher.example.com']);
  assert.deepEqual(result.rules[2].condition.requestDomains, ['api.example.com']);
  assert.deepEqual(result.rules[2].condition.requestMethods, ['get', 'post']);
  assert.equal(result.rules[2].condition.isUrlFilterCaseSensitive, true);
});

test('important blocking rules outrank ordinary exceptions in the generated priority model', () => {
  const parsed = parseFilterList([
    '@@||ads.example.com^',
    '||ads.example.com^$important'
  ].join('\n'));
  const [exception, important] = compileFilterListToDnr(parsed).rules;
  assert.equal(exception.action.type, 'allow');
  assert.equal(important.action.type, 'block');
  assert.ok(important.priority > exception.priority);
});

test('badfilter disables the matching network rule', () => {
  const parsed = parseFilterList([
    '||ads.example.com^$script,third-party',
    '||ads.example.com^$script,third-party,badfilter',
    '||other.example.com^$script'
  ].join('\n'));
  const result = compileFilterListToDnr(parsed);
  assert.equal(result.rules.length, 1);
  assert.equal(result.rules[0].condition.urlFilter, '||other.example.com^');
  assert.equal(result.counts.disabledByBadfilter, 1);
});

test('does not compile redirect, scriptlet, cosmetic or HTML rules as ordinary blocks', () => {
  const parsed = parseFilterList([
    '||ads.example.com^$redirect=noopjs',
    'example.com##.ad',
    'example.com##+js(abort-on-property-read, ad)',
    'example.com#%#//scriptlet("abort-on-property-read", "ad")'
  ].join('\n'));
  const result = compileFilterListToDnr(parsed);
  assert.equal(result.rules.length, 0);
  assert.equal(result.counts.skippedAdvanced, 1);
  assert.equal(result.counts.skippedCosmetic, 3);
});

test('reports unsupported modifiers explicitly', () => {
  const parsed = parseFilterList('||ads.example.com^$popup,unknownmodifier=value');
  const result = compileFilterListToDnr(parsed);
  assert.equal(result.rules.length, 0);
  assert.equal(result.counts.skippedUnsupported, 1);
  assert.match(result.diagnostics[0].reason, /unsupported-options/);
});

test('deduplicates resource types and domain options', () => {
  const parsed = parseFilterList('||ads.example.com^$script,script,domain=site.example.com|site.example.com');
  const entry = parsed.entries[0];
  assert.deepEqual(entry.options.includedResourceTypes, ['script']);
  assert.deepEqual(entry.options.domains.included, ['site.example.com']);
});

test('enforces byte, line, entry and per-line limits', () => {
  assert.throws(() => parseFilterList('x'.repeat(FILTER_ENGINE_LIMITS.maxBytes + 1)), /bytes/);
  assert.throws(() => parseFilterList('\n'.repeat(FILTER_ENGINE_LIMITS.maxLines)), /lines/);
  const longLine = `||${'a'.repeat(FILTER_ENGINE_LIMITS.maxLineLength)}.example^`;
  const parsed = parseFilterList(longLine);
  assert.equal(parsed.stats.invalid, 1);
});

test('classifies parser coverage without claiming unsupported features are active', () => {
  const parsed = parseFilterList([
    '||ads.example.com^',
    'example.com##.ad',
    'example.com##+js(abort-on-property-read, ad)',
    '||api.example.com^$removeparam=utm'
  ].join('\n'));
  const compatibility = classifyFilterCompatibility(parsed.entries);
  assert.equal(compatibility.networkDnrCandidate, 1);
  assert.equal(compatibility.cosmeticNeedsRenderer, 1);
  assert.equal(compatibility.scriptletNeedsBundledResource, 1);
  assert.equal(compatibility.networkNeedsAdvancedCompiler, 1);
});

test('rejects invalid DNR compiler limits', () => {
  const parsed = parseFilterList('||ads.example.com^');
  assert.throws(() => compileFilterListToDnr(parsed, { maxRules: 30_001 }), /maxRules/);
  assert.throws(() => compileFilterListToDnr(parsed, { firstId: 0 }), /firstId/);
});

test('enforces compiled rule count cap rather than silently truncating the filter list', () => {
  const lines = Array.from({ length: 3 }, (_, i) => `||ads${i}.example.com^`).join('\n');
  const parsed = parseFilterList(lines);
  assert.throws(() => compileFilterListToDnr(parsed, { maxRules: 2 }), /exceeds the 2-rule limit/);
});
