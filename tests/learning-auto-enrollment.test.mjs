import test from 'node:test';
import assert from 'node:assert/strict';
import { getAutoEnrollmentHostname } from '../src/core/learning-auto-enrollment.js';
import { MAX_LEARNING_SITES } from '../src/core/learning-store.js';

function learning(overrides = {}) {
  return { enabled: true, autoEnroll: true, sites: [], ...overrides };
}
function candidate(overrides = {}) {
  return getAutoEnrollmentHostname({
    learning: learning(), url: 'https://example.com/article', incognito: false, tabActive: true, ...overrides
  });
}

test('auto-enrolls an eligible exact hostname only after explicit dual opt-in', () => {
  assert.equal(candidate(), 'example.com');
  assert.equal(candidate({ learning: learning({ enabled: false }) }), null);
  assert.equal(candidate({ learning: learning({ autoEnroll: false }) }), null);
});

test('auto-enrollment requires a normal active tab', () => {
  assert.equal(candidate({ incognito: true }), null);
  assert.equal(candidate({ incognito: undefined }), null);
  assert.equal(candidate({ tabActive: false }), null);
});

test('only HTTP and HTTPS top-level URL candidates are eligible', () => {
  assert.equal(candidate({ url: 'chrome://settings/' }), null);
  assert.equal(candidate({ url: 'file:///tmp/document.html' }), null);
  assert.equal(candidate({ url: 'javascript:alert(1)' }), null);
});

test('sensitive-looking hosts and paths are excluded', () => {
  assert.equal(candidate({ url: 'https://bank.example.com/' }), null);
  assert.equal(candidate({ url: 'https://example.com/account/login' }), null);
  assert.equal(candidate({ url: 'https://health.example.com/' }), null);
});

test('local, private, and reserved hosts are excluded from automatic enrollment', () => {
  assert.equal(candidate({ url: 'http://127.0.0.1:4173/behaviour' }), null);
  assert.equal(candidate({ url: 'http://localhost:4173/' }), null);
  assert.equal(candidate({ url: 'http://intranet/' }), null);
  assert.equal(candidate({ url: 'https://example.test/' }), null);
  assert.equal(candidate({ url: 'https://portal.corp/' }), null);
});

test('exact-hostname enrollment does not inherit subdomains or overwrite paused sites', () => {
  assert.equal(candidate({ learning: learning({ sites: [{ hostname: 'example.com', enabled: true }] }) }), null);
  assert.equal(candidate({ learning: learning({ sites: [{ hostname: 'example.com', enabled: false }] }) }), null);
  assert.equal(candidate({ learning: learning({ sites: [{ hostname: 'shop.example.com', enabled: true }] }) }), 'example.com');
});

test('automatic enrollment stops at the 50-site ceiling', () => {
  const sites = Array.from({ length: MAX_LEARNING_SITES }, (_, index) => ({ hostname: `site${index}.example`, enabled: true }));
  assert.equal(candidate({ learning: learning({ sites }) }), null);
});
