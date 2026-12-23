import test from 'node:test';
import assert from 'node:assert/strict';
import { decideWebRequestAction, selectOperaRules } from '../src/protection/webrequest-rule-matcher.js';

const rules = [
  { id: 1, priority: 100, action: { type: 'allow' }, condition: { requestDomains: ['captcha.example.com'], resourceTypes: ['script'] } },
  { id: 10, priority: 25, action: { type: 'block' }, condition: { requestDomains: ['ads.example.com'], resourceTypes: ['script', 'image'] } },
  { id: 20, priority: 30, action: { type: 'block' }, condition: { urlFilter: '/coinhive.min.js', resourceTypes: ['script'] } },
  { id: 30, priority: 40, action: { type: 'block' }, condition: { requestDomains: ['same-site-ad.example.com'], domainType: 'thirdParty', resourceTypes: ['script'] } }
];

test('Opera matcher blocks a request matching a packaged destination-domain rule', () => {
  assert.deepEqual(decideWebRequestAction(rules, { url: 'https://cdn.ads.example.com/ad.js', type: 'script', initiator: 'https://publisher.test' }), { action: 'block', matchedRuleId: 10 });
});

test('higher-priority explicit allow exceptions win over block rules', () => {
  const withAllow = [...rules, { id: 11, priority: 90, action: { type: 'block' }, condition: { requestDomains: ['captcha.example.com'], resourceTypes: ['script'] } }];
  assert.deepEqual(decideWebRequestAction(withAllow, { url: 'https://captcha.example.com/api.js', type: 'script', initiator: 'https://publisher.test' }), { action: 'allow', matchedRuleId: 1 });
});

test('Opera matcher supports known cryptominer URL path signatures', () => {
  assert.deepEqual(decideWebRequestAction(rules, { url: 'https://cdn.example.org/miners/coinhive.min.js', type: 'script' }), { action: 'block', matchedRuleId: 20 });
});

test('Opera matcher does not approximate third-party classification without public-suffix data', () => {
  assert.deepEqual(decideWebRequestAction(rules, { url: 'https://same-site-ad.example.com/script.js', type: 'script', initiator: 'https://publisher.example.com' }), { action: 'none', matchedRuleId: null });
});

test('Opera matcher respects the resource type condition', () => {
  assert.deepEqual(decideWebRequestAction(rules, { url: 'https://cdn.ads.example.com/ad.js', type: 'font', initiator: 'https://publisher.test' }), { action: 'none', matchedRuleId: null });
});

test('Opera rules are selected independently by category and only allow/block actions are considered', () => {
  const selected = selectOperaRules({ adsEnabled: true, minersEnabled: false, adsRules: [rules[0], rules[1]], minerRules: [rules[2]] });
  assert.deepEqual(selected.map((rule) => rule.id), [1, 10]);
});

test('Opera matcher fully detaches configured rules when the global switch is off', () => {
  assert.deepEqual(selectOperaRules({ globalEnabled: false, adsEnabled: true, minersEnabled: true, adsRules: [rules[1]], minerRules: [rules[2]] }), []);
});
