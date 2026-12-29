import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalFilterDomain } from '../src/adblocker/engine/domain.js';
import { parseFilterList } from '../src/adblocker/engine/parser.js';
import { compileFilterListToDnr } from '../src/adblocker/engine/dnr-compiler.js';
import { buildCosmeticCatalog } from '../src/adblocker/engine/cosmetic-compiler.js';

test('canonical filter domains accept public hostnames and reject broad or local targets', () => {
  assert.equal(canonicalFilterDomain('ads.example.com'), 'ads.example.com');
  assert.equal(canonicalFilterDomain('Ads.Example.com.'), 'ads.example.com');
  assert.equal(canonicalFilterDomain('co.uk'), null);
  assert.equal(canonicalFilterDomain('localhost'), null);
  assert.equal(canonicalFilterDomain('127.0.0.1'), null);
  assert.equal(canonicalFilterDomain('example.com/path'), null);
});

test('ABP network syntax is translated into DNR block and exception rules', () => {
  const parsed = parseFilterList([
    '||ads.example^$script,third-party',
    '@@||cdn.example^$image',
    '||tracker.example^$xmlhttprequest,domain=publisher.example'
  ].join('\n'), { sourceId: 'test-list' });
  const result = compileFilterListToDnr(parsed, { firstId: 10, maxRules: 100 });

  assert.equal(result.rules.length, 3);
  assert.equal(result.rules[0].id, 10);
  assert.equal(result.rules[0].action.type, 'block');
  assert.deepEqual(result.rules[0].condition.resourceTypes, ['script']);
  assert.equal(result.rules[0].condition.domainType, 'thirdParty');
  assert.equal(result.rules[1].action.type, 'allow');
  assert.equal(result.rules[1].priority, 200);
  assert.deepEqual(result.rules[1].condition.resourceTypes, ['image']);
  assert.deepEqual(result.rules[2].condition.initiatorDomains, ['publisher.example']);
  assert.equal(result.counts.compiled, 3);
});

test('badfilter directives disable matching network rules', () => {
  const parsed = parseFilterList([
    '||ads.example^',
    '||ads.example^$badfilter'
  ].join('\n'), { sourceId: 'badfilter-test' });
  const result = compileFilterListToDnr(parsed);
  assert.equal(result.rules.length, 0);
  assert.equal(result.counts.disabledByBadfilter, 1);
});

test('unsupported advanced modifiers and regular expressions are reported, not silently enforced', () => {
  const parsed = parseFilterList([
    '/^https?:\\/\\/ads\\.example/',
    '||ads.example^$removeparam=campaign',
    '||ads.example^$unknownmodifier'
  ].join('\n'), { sourceId: 'unsupported-test' });
  const result = compileFilterListToDnr(parsed);
  assert.equal(result.rules.length, 0);
  assert.ok(result.counts.skippedUnsupported + result.counts.skippedAdvanced > 0);
  assert.ok(result.diagnostics.some((entry) => entry.status === 'unsupported'
    || entry.status === 'parsed-not-enforced'));
});

test('cosmetic compilation keeps generic/site filters and exceptions separate', () => {
  const parsed = parseFilterList([
    '##.generic-ad',
    'example.com##.sponsor',
    'example.com#@#.sponsor',
    'news.example.com##div:has-text(ad)'
  ].join('\n'), { sourceId: 'cosmetic-test' });
  const result = buildCosmeticCatalog([parsed]);

  assert.ok(result.generic.includes('.generic-ad'));
  assert.ok(result.domainSelectors['example.com'].includes('.sponsor'));
  assert.ok(result.domainExclusions['example.com'].includes('.sponsor'));
  assert.ok(result.stats.skippedAdvanced >= 1);
});

test('hosts-file rules compile to anchored domain blocks', () => {
  const parsed = parseFilterList('0.0.0.0 ads.example.com\n', { sourceId: 'hosts-test' });
  const result = compileFilterListToDnr(parsed);
  assert.equal(result.rules.length, 1);
  assert.equal(result.rules[0].condition.urlFilter, '||ads.example.com^');
});
