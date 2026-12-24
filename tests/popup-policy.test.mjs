import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePopupHostname, popupDomainMatches, decidePopupAction } from '../src/protection/popup-policy.js';

test('normalizes hostnames and HTTP(S) origins without accepting paths or credentials', () => {
  assert.equal(normalizePopupHostname('ADS.Example.com'), 'ads.example.com');
  assert.equal(normalizePopupHostname('https://ads.example.com/'), 'ads.example.com');
  assert.equal(normalizePopupHostname('https://ads.example.com/login'), null);
  assert.equal(normalizePopupHostname('https://user:pass@example.com'), null);
  assert.equal(normalizePopupHostname('javascript:alert(1)'), null);
});

test('domain rules match the exact hostname and subdomains, not lookalike suffixes', () => {
  assert.equal(popupDomainMatches('ads.example.com', ['example.com']), true);
  assert.equal(popupDomainMatches('example.com', ['example.com']), true);
  assert.equal(popupDomainMatches('notexample.com', ['example.com']), false);
  assert.equal(popupDomainMatches('evil-example.com', ['example.com']), false);
});

test('off mode allows unknown destinations and observe-only is no longer a policy mode', () => {
  assert.equal(decidePopupAction({ mode: 'off', destinationUrl: 'https://bad.example' }).action, 'allow');
  assert.equal(decidePopupAction({ mode: 'observe', destinationUrl: 'https://bad.example' }).action, 'allow');
});

test('enforce mode closes explicit blocked domains and their subdomains', () => {
  const decision = decidePopupAction({
    mode: 'enforce', destinationUrl: 'https://click.bad.example/landing', blockedDomains: ['bad.example']
  });
  assert.equal(decision.action, 'close');
  assert.equal(decision.reason, 'user-blocklist');
});

test('allowlist wins over the blocklist and duplicate evidence', () => {
  const decision = decidePopupAction({
    mode: 'enforce', destinationUrl: 'https://login.example.com/oauth',
    blockedDomains: ['example.com'], allowedDomains: ['login.example.com'], duplicateSameClick: true
  });
  assert.equal(decision.action, 'allow');
  assert.equal(decision.reason, 'user-allowlist');
});

test('unknown destinations are allowed even in enforce mode without specific evidence', () => {
  assert.equal(decidePopupAction({ mode: 'enforce', destinationUrl: 'https://unknown.example' }).action, 'allow');
});

test('only confirmed duplicate destinations are closed by the duplicate evidence path', () => {
  const decision = decidePopupAction({ mode: 'enforce', destinationUrl: 'https://shop.example/product', duplicateSameClick: true });
  assert.equal(decision.action, 'close');
  assert.equal(decision.reason, 'confirmed-same-click-duplicate');
});

test('non-web and credential-bearing popup targets fail open', () => {
  assert.equal(decidePopupAction({ mode: 'enforce', destinationUrl: 'chrome://settings', blockedDomains: ['settings'] }).action, 'allow');
  assert.equal(decidePopupAction({ mode: 'enforce', destinationUrl: 'https://user:pass@bad.example', blockedDomains: ['bad.example'] }).action, 'allow');
});


test('trailing-dot hostnames are normalized consistently for domain matching', () => {
  assert.equal(popupDomainMatches('ads.example.com.', ['example.com.']), true);
  assert.equal(popupDomainMatches('notexample.com', ['example.com.']), false);
});
