import test from 'node:test';
import assert from 'node:assert/strict';
import { ClickIntentRegistry, normalizeDestination } from '../src/protection/click-intent.js';

test('destination normalization keeps distinct query parameters', () => {
  assert.equal(
    normalizeDestination('https://files.example/download?id=one&token=A'),
    'https://files.example/download?id=one&token=A'
  );
  assert.notEqual(
    normalizeDestination('https://files.example/download?id=one&token=A'),
    normalizeDestination('https://files.example/download?id=one&token=B')
  );
});

test('only HTTP and HTTPS destinations are eligible', () => {
  assert.equal(normalizeDestination('javascript:alert(1)'), null);
  assert.equal(normalizeDestination('data:text/plain,hello'), null);
  assert.equal(normalizeDestination('https://example.com/path'), 'https://example.com/path');
});

test('late click intent matches a popup whose URL was already observed', () => {
  const registry = new ClickIntentRegistry();
  const now = 50_000;
  registry.registerCandidate({
    tabId: 20,
    openerTabId: 10,
    openerFrameId: 0,
    initialUrl: 'https://download.example/first?key=123',
    timestamp: now
  });
  assert.equal(registry.getCandidate(20).trusted, false);
  registry.recordIntent({
    tabId: 10,
    destination: 'https://download.example/first?key=123',
    timestamp: now + 70,
    intentId: 'intent-a'
  });
  assert.equal(registry.getCandidate(20).trusted, true);
  assert.equal(registry.getCandidate(20).intentId, 'intent-a');
});

test('same-domain sibling URL does not inherit a click', () => {
  const registry = new ClickIntentRegistry();
  const now = 70_000;
  registry.recordIntent({ tabId: 1, destination: 'https://links.example/get?id=good&token=1', timestamp: now });
  registry.registerCandidate({ tabId: 2, openerTabId: 1, openerFrameId: 0, initialUrl: 'https://links.example/get?id=bad&token=2', timestamp: now + 20 });
  assert.equal(registry.getCandidate(2).trusted, false);
});

test('candidate can observe a redirect after exact destination match', () => {
  const registry = new ClickIntentRegistry();
  const now = 90_000;
  registry.recordIntent({ tabId: 3, destination: 'https://short.example/start?x=1', timestamp: now });
  registry.registerCandidate({ tabId: 4, openerTabId: 3, openerFrameId: 0, initialUrl: 'https://short.example/start?x=1', timestamp: now + 1 });
  assert.equal(registry.getCandidate(4).trusted, true);
  assert.equal(registry.observeNavigation({ tabId: 4, url: 'https://files.example/final?id=abc', timestamp: now + 300 }), true);
  assert.equal(registry.getCandidate(4).observedUrls.has('https://files.example/final?id=abc'), true);
});

test('expired intents do not bless later tabs', () => {
  const registry = new ClickIntentRegistry({ intentTtlMs: 100 });
  const now = 100_000;
  registry.recordIntent({ tabId: 7, destination: 'https://expired.example/file', timestamp: now });
  registry.registerCandidate({ tabId: 8, openerTabId: 7, openerFrameId: 0, initialUrl: 'https://expired.example/file', timestamp: now + 500 });
  assert.equal(registry.getCandidate(8).trusted, false);
});

test('opener mismatch does not trust a destination', () => {
  const registry = new ClickIntentRegistry();
  const now = 110_000;
  registry.recordIntent({ tabId: 1, destination: 'https://example.org/file', timestamp: now });
  registry.registerCandidate({ tabId: 2, openerTabId: 99, openerFrameId: 0, initialUrl: 'https://example.org/file', timestamp: now + 1 });
  assert.equal(registry.getCandidate(2).trusted, false);
});

test('an already expired candidate is not matched by a late message', () => {
  const registry = new ClickIntentRegistry({ candidateTtlMs: 100 });
  const now = 120_000;
  registry.registerCandidate({ tabId: 31, openerTabId: 30, openerFrameId: 0, initialUrl: 'https://old.example/file', timestamp: now });
  registry.recordIntent({ tabId: 30, destination: 'https://old.example/file', timestamp: now + 500 });
  assert.equal(registry.getCandidate(31), null, 'expired candidates are pruned and cannot be trusted');
});


test('frame-specific click intent is required when the opener frame is known', () => {
  const registry = new ClickIntentRegistry();
  const now = 130_000;
  registry.recordIntent({ tabId: 40, frameId: 7, destination: 'https://frame.example/file?id=1', timestamp: now });
  registry.registerCandidate({ tabId: 41, openerTabId: 40, openerFrameId: 2, initialUrl: 'https://frame.example/file?id=1', timestamp: now + 1 });
  assert.equal(registry.getCandidate(41).trusted, false);
  registry.registerCandidate({ tabId: 42, openerTabId: 40, openerFrameId: 7, initialUrl: 'https://frame.example/file?id=1', timestamp: now + 2 });
  assert.equal(registry.getCandidate(42).trusted, true);
});

test('duplicate candidate registration preserves already observed URLs', () => {
  const registry = new ClickIntentRegistry();
  const now = 140_000;
  registry.registerCandidate({ tabId: 51, openerTabId: 50, openerFrameId: 0, initialUrl: 'https://start.example/one', timestamp: now });
  registry.observeNavigation({ tabId: 51, url: 'https://redirect.example/two', timestamp: now + 10 });
  registry.registerCandidate({ tabId: 51, openerTabId: 50, openerFrameId: 3, initialUrl: 'https://start.example/one', timestamp: now + 20 });
  assert.equal(registry.getCandidate(51).observedUrls.has('https://redirect.example/two'), true);
  assert.equal(registry.getCandidate(51).openerFrameId, 3);
});


test('candidate without known source frame remains untrusted', () => {
  const registry = new ClickIntentRegistry();
  const now = 150_000;
  registry.recordIntent({ tabId: 60, frameId: 0, destination: 'https://unknown-frame.example/file', timestamp: now });
  registry.registerCandidate({ tabId: 61, openerTabId: 60, initialUrl: 'https://unknown-frame.example/file', timestamp: now + 1 });
  assert.equal(registry.getCandidate(61).trusted, false);
});


test('URL credentials are rejected instead of being included in click correlation', () => {
  assert.equal(normalizeDestination('https://user:pass@example.com/file'), null);
});

test('a candidate opened well before a click cannot be trusted later', () => {
  const registry = new ClickIntentRegistry({ candidateCreationSkewMs: 100 });
  const now = 160_000;
  registry.registerCandidate({
    tabId: 71, openerTabId: 70, openerFrameId: 0,
    initialUrl: 'https://same.example/file?token=one', timestamp: now
  });
  registry.recordIntent({
    tabId: 70, destination: 'https://same.example/file?token=one',
    timestamp: now + 500, intentId: 'new-click'
  });
  assert.equal(registry.getCandidate(71).trusted, false);
});

test('one click intent can trust only one matching candidate tab', () => {
  const registry = new ClickIntentRegistry();
  const now = 170_000;
  registry.recordIntent({ tabId: 80, destination: 'https://one.example/file?token=x', timestamp: now, intentId: 'one-use' });
  registry.registerCandidate({ tabId: 81, openerTabId: 80, openerFrameId: 0, initialUrl: 'https://one.example/file?token=x', timestamp: now + 10 });
  registry.registerCandidate({ tabId: 82, openerTabId: 80, openerFrameId: 0, initialUrl: 'https://one.example/file?token=x', timestamp: now + 20 });
  assert.equal(registry.getCandidate(81).trusted, true);
  assert.equal(registry.getCandidate(82).trusted, false);
});

test('candidate redirect observations are bounded and keep the original destination', () => {
  const registry = new ClickIntentRegistry({ maxObservedUrls: 3 });
  const now = 180_000;
  registry.registerCandidate({ tabId: 91, openerTabId: 90, openerFrameId: 0, initialUrl: 'https://start.example/file', timestamp: now });
  registry.observeNavigation({ tabId: 91, url: 'https://redirect.example/1', timestamp: now + 1 });
  registry.observeNavigation({ tabId: 91, url: 'https://redirect.example/2', timestamp: now + 2 });
  registry.observeNavigation({ tabId: 91, url: 'https://redirect.example/3', timestamp: now + 3 });
  const observed = registry.getCandidate(91).observedUrls;
  assert.equal(observed.size, 3);
  assert.equal(observed.has('https://start.example/file'), true);
  assert.equal(observed.has('https://redirect.example/3'), true);
  assert.equal(observed.has('https://redirect.example/1'), false);
});

test('candidate registry has a fixed memory ceiling', () => {
  const registry = new ClickIntentRegistry({ maxCandidates: 2 });
  const now = 190_000;
  for (let tabId = 100; tabId < 103; tabId += 1) {
    registry.registerCandidate({ tabId, openerTabId: 99, openerFrameId: 0, initialUrl: `https://site.example/${tabId}`, timestamp: now + tabId });
  }
  assert.equal(registry.candidatesByTab.size, 2);
  assert.equal(registry.getCandidate(100), null, 'oldest candidate is evicted first at capacity');
});


test('one exact trusted click with multiple targets emits a coarse signal only after its window closes', () => {
  const registry = new ClickIntentRegistry();
  const now = 210_000;
  registry.recordIntent({
    tabId: 200, frameId: 0, destination: 'https://downloads.example/start?id=exact',
    timestamp: now, intentId: 'gesture-1', sourceHostname: 'example.com'
  });
  registry.registerCandidate({ tabId: 201, openerTabId: 200, openerFrameId: 0,
    initialUrl: 'https://downloads.example/start?id=exact', timestamp: now + 80 });
  registry.registerCandidate({ tabId: 202, openerTabId: 200, openerFrameId: 0,
    initialUrl: 'https://popup.example/promo', timestamp: now + 140 });
  assert.deepEqual(registry.drainWindowSignals(now + 1_000), [], 'do not decide while another click could make the group ambiguous');
  assert.deepEqual(registry.drainWindowSignals(now + 1_201), [{
    sourceHostname: 'example.com', targetCount: 2, duplicateTargetTabIds: [], exactTargetTabId: 201,
    duplicateDestination: 'https://downloads.example/start?id=exact', timestamp: now + 140
  }]);
  assert.deepEqual(registry.drainWindowSignals(now + 2_000), []);
});

test('one new target is not reported as duplicate-window behaviour', () => {
  const registry = new ClickIntentRegistry();
  const now = 220_000;
  registry.recordIntent({ tabId: 210, frameId: 0, destination: 'https://downloads.example/file',
    timestamp: now, sourceHostname: 'example.com' });
  registry.registerCandidate({ tabId: 211, openerTabId: 210, openerFrameId: 0,
    initialUrl: 'https://downloads.example/file', timestamp: now + 30 });
  assert.deepEqual(registry.drainWindowSignals(), []);
});

test('a second click during the pending correlation window cancels duplicate-window evidence', () => {
  const registry = new ClickIntentRegistry();
  const now = 230_000;
  registry.recordIntent({ tabId: 220, frameId: 0, destination: 'https://target.example/a', timestamp: now, sourceHostname: 'example.com' });
  registry.registerCandidate({ tabId: 221, openerTabId: 220, openerFrameId: 0, initialUrl: 'https://target.example/a', timestamp: now + 20 });
  registry.registerCandidate({ tabId: 222, openerTabId: 220, openerFrameId: 0, initialUrl: 'https://popup.example/', timestamp: now + 40 });
  assert.deepEqual(registry.drainWindowSignals(now + 500), []);
  registry.recordIntent({ tabId: 220, frameId: 0, destination: 'https://target.example/b', timestamp: now + 700, sourceHostname: 'example.com' });
  assert.deepEqual(registry.drainWindowSignals(now + 1_300), []);
  assert.deepEqual(registry.drainWindowSignals(now + 2_000), []);
});

test('sensitive destinations are excluded from duplicate-window evidence', () => {
  const registry = new ClickIntentRegistry();
  const now = 240_000;
  registry.recordIntent({ tabId: 230, frameId: 0, destination: 'https://target.example/start', timestamp: now, sourceHostname: 'example.com' });
  registry.registerCandidate({ tabId: 231, openerTabId: 230, openerFrameId: 0, initialUrl: 'https://target.example/start', timestamp: now + 20 });
  registry.registerCandidate({ tabId: 232, openerTabId: 230, openerFrameId: 0, initialUrl: 'https://payment.example/checkout', timestamp: now + 30 });
  assert.deepEqual(registry.drainWindowSignals(), []);
});

test('same-click exact duplicate targets are separated from the intended destination', () => {
  const registry = new ClickIntentRegistry();
  registry.recordIntent({ tabId: 40, frameId: 0, destination: 'https://offer.example/welcome', timestamp: 10_000, sourceHostname: 'publisher.example' });
  const intended = registry.registerCandidate({ tabId: 41, openerTabId: 40, openerFrameId: 0, initialUrl: 'https://offer.example/welcome', timestamp: 10_020 });
  assert.equal(intended.trusted, true);
  const duplicate = registry.registerCandidate({ tabId: 42, openerTabId: 40, openerFrameId: 0, initialUrl: 'https://offer.example/welcome', timestamp: 10_030 });
  assert.equal(duplicate.trusted, false);
  const signals = registry.drainWindowSignals(11_300);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].exactTargetTabId, 41);
  assert.deepEqual(signals[0].duplicateTargetTabIds, [42]);
});

test('different popup destinations from one click are observed but not marked as exact duplicates', () => {
  const registry = new ClickIntentRegistry();
  registry.recordIntent({ tabId: 50, frameId: 0, destination: 'https://offer.example/welcome', timestamp: 20_000, sourceHostname: 'publisher.example' });
  registry.registerCandidate({ tabId: 51, openerTabId: 50, openerFrameId: 0, initialUrl: 'https://offer.example/welcome', timestamp: 20_020 });
  registry.registerCandidate({ tabId: 52, openerTabId: 50, openerFrameId: 0, initialUrl: 'https://support.example/help', timestamp: 20_030 });
  const signals = registry.drainWindowSignals(21_300);
  assert.equal(signals.length, 1);
  assert.deepEqual(signals[0].duplicateTargetTabIds, []);
});
