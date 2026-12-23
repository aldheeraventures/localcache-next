import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const ads = JSON.parse(fs.readFileSync(new URL('../rules/ads-and-trackers.json', import.meta.url), 'utf8'));
const crypto = JSON.parse(fs.readFileSync(new URL('../rules/cryptominers.json', import.meta.url), 'utf8'));

test('expanded ads and tracker ruleset keeps protective exceptions and third-party domain groups', () => {
  assert.equal(ads.length, 12);
  assert.equal(ads.filter((rule) => rule.action.type === 'block').length, 10);
  assert.equal(ads.filter((rule) => rule.action.type === 'allow').length, 2);
  assert.deepEqual(ads.map((rule) => rule.id), [1, 2, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.ok(ads.some((rule) => rule.id === 1 && rule.condition.requestDomains.includes('stripe.com')));
  const expanded = ads.filter((rule) => rule.id >= 13);
  const domains = expanded.flatMap((rule) => rule.condition.requestDomains ?? []);
  assert.equal(domains.length, 301);
  assert.equal(new Set(domains).size, domains.length);
  assert.ok(expanded.every((rule) => rule.action.type === 'block'));
  assert.ok(expanded.every((rule) => rule.condition.domainType === 'thirdParty'));
  assert.ok(expanded.every((rule) => !rule.condition.resourceTypes.includes('main_frame')));
  assert.ok(expanded.every((rule) => rule.condition.requestDomains.length <= 50));
});

test('expanded cryptominer rules include NoCoin domain and path signatures without generic miner.js matching', () => {
  assert.equal(crypto.length, 57);
  assert.ok(crypto.every((rule) => rule.action.type === 'block'));
  assert.ok(crypto.every((rule) => rule.condition.regexFilter === undefined));
  assert.ok(crypto.some((rule) => rule.condition.resourceTypes.includes('websocket')));
  const domainRules = crypto.filter((rule) => rule.id >= 213 && rule.id <= 215);
  const addedDomains = domainRules.flatMap((rule) => rule.condition.requestDomains ?? []);
  assert.equal(addedDomains.length, 108);
  assert.equal(new Set(addedDomains).size, addedDomains.length);
  assert.ok(domainRules.every((rule) => rule.condition.domainType === 'thirdParty'));
  assert.ok(domainRules.every((rule) => !rule.condition.resourceTypes.includes('main_frame')));
  const signatureRules = crypto.filter((rule) => rule.id >= 216);
  assert.equal(signatureRules.length, 42);
  assert.ok(signatureRules.every((rule) => rule.condition.domainType === 'thirdParty'));
  assert.ok(signatureRules.every((rule) => typeof rule.condition.urlFilter === 'string'));
  assert.ok(signatureRules.every((rule) => !rule.condition.resourceTypes.includes('main_frame')));
  assert.ok(!signatureRules.some((rule) => rule.condition.urlFilter === '/miner.js'));
});

test('bundled starter rules have unique IDs and explicit request resource types', () => {
  for (const rules of [ads, crypto]) {
    const ids = rules.map((rule) => rule.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(rules.every((rule) => Number.isInteger(rule.priority) && rule.priority > 0));
    assert.ok(rules.every((rule) => Array.isArray(rule.condition.resourceTypes) && rule.condition.resourceTypes.length));
  }
});
