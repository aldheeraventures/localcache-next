import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFilterSourceRules,
  FILTER_LIMITS,
  isValidStoredFilterRule,
  parseFilterSource
} from '../src/protection/filter-parser.js';

 test('parses hosts-file domains and the supported exact-domain ABP subset', () => {
  const parsed = parseFilterSource(`! sample list\n[Adblock Plus 2.0]\n0.0.0.0 ads.example.com tracker.example.net\n127.0.0.1 localhost\n||metrics.example.org^$script,xmlhttprequest,third-party\n||images.example.org^$image\n`);
  assert.equal(parsed.stats.uniqueDomains, 4);
  assert.equal(parsed.stats.hostsLines, 1);
  assert.equal(parsed.stats.abpLines, 2);
  assert.ok(parsed.groups.some((group) => group.domains.includes('ads.example.com') && group.resourceTypes === null));
  assert.ok(parsed.groups.some((group) => group.domains.includes('metrics.example.org') && group.domainType === 'thirdParty' && group.resourceTypes.includes('script')));
  assert.ok(parsed.groups.some((group) => group.domains.includes('images.example.org') && group.resourceTypes.includes('image')));
});

test('keeps one domain in separate groups when filter options differ', () => {
  const parsed = parseFilterSource('||cdn.example.com^$script\n||cdn.example.com^$image\n');
  assert.equal(parsed.stats.uniqueDomains, 1);
  assert.equal(parsed.groups.length, 2);
  assert.deepEqual(parsed.groups.map((group) => group.resourceTypes[0]), ['image', 'script']);
});

test('ignores exceptions and skips unsupported ABP patterns instead of guessing', () => {
  const parsed = parseFilterSource([
    '@@||safe.example.com^',
    '||ads.example.com^$script,domain=publisher.example',
    '||ads.example.com^$important',
    'example.com##.advert',
    '/adserver\\.js/',
    '! comment',
    '0.0.0.0 not_valid.example'
  ].join('\n'));
  assert.equal(parsed.stats.uniqueDomains, 0);
  assert.equal(parsed.stats.unsupportedLines, 4);
  assert.equal(parsed.stats.exceptionLines, 1);
  assert.equal(parsed.stats.ignoredLines, 1);
  assert.equal(parsed.stats.invalidLines, 1);
});

test('rejects filter sources above byte and line limits', () => {
  assert.throws(() => parseFilterSource('x'.repeat(FILTER_LIMITS.maxBytes + 1)), /byte limit/);
  assert.throws(() => parseFilterSource('\n'.repeat(FILTER_LIMITS.maxLines)), /line limit/);
});

test('builds deterministic domain-chunk DNR block rules with source-specific IDs', () => {
  const lines = Array.from({ length: 205 }, (_, index) => `domain${index}.filters.testdomain.org`).join('\n');
  const parsed = parseFilterSource(lines);
  const rules = buildFilterSourceRules(parsed, 2);
  assert.equal(rules.length, 3);
  assert.deepEqual(rules.map((rule) => rule.condition.requestDomains.length), [100, 100, 5]);
  assert.equal(rules[0].id, 2_001_001);
  assert.ok(rules.every((rule) => rule.action.type === 'block' && rule.priority === 20));
  assert.deepEqual(rules, buildFilterSourceRules(parsed, 2));
});

test('stored filter rules reject allow/redirect actions and out-of-slot IDs', () => {
  const parsed = parseFilterSource('ads.example.com');
  const [rule] = buildFilterSourceRules(parsed, 1);
  assert.equal(isValidStoredFilterRule(rule, 1), true);
  assert.equal(isValidStoredFilterRule({ ...rule, action: { type: 'allow' } }, 1), false);
  assert.equal(isValidStoredFilterRule({ ...rule, id: rule.id + 500 }, 1), false);
  assert.equal(isValidStoredFilterRule({ ...rule, condition: { ...rule.condition, urlFilter: '||evil.test' } }, 1), false);
});

test('stored-rule validator rejects extra action/condition fields, duplicate domains and invalid slots', () => {
  const parsed = parseFilterSource('ads.example.com');
  const [rule] = buildFilterSourceRules(parsed, 0);
  assert.equal(isValidStoredFilterRule(rule, 0), true);
  assert.equal(isValidStoredFilterRule({ ...rule, action: { type: 'block', redirect: { extensionPath: '/evil' } } }, 0), false);
  assert.equal(isValidStoredFilterRule({ ...rule, condition: { ...rule.condition, regexFilter: '.*' } }, 0), false);
  assert.equal(isValidStoredFilterRule({ ...rule, condition: { requestDomains: ['ads.example.com', 'ads.example.com'] } }, 0), false);
  assert.equal(isValidStoredFilterRule(rule, -1), false);
  assert.equal(isValidStoredFilterRule(rule, 8), false);
});


test('skips private-use suffixes and unsafe broad public/shared-hosting domains', () => {
  const parsed = parseFilterSource([
    'ads.example.com',
    'router.internal',
    'printer.home.arpa',
    'home.arpa',
    'github.io',
    'co.uk',
    'cloudfront.net',
    'service.private'
  ].join('\n'));
  assert.equal(parsed.stats.uniqueDomains, 1);
  assert.ok(parsed.groups.some((group) => group.domains.includes('ads.example.com')));
  assert.equal(parsed.stats.invalidLines, 7);
});
