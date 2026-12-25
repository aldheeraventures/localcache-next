import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../src/content/site-insights-observer.js', import.meta.url), 'utf8');

function makeContext({ pathname = '/article', readyState = 'complete' } = {}) {
  const sent = [];
  const timers = [];
  const listeners = new Map();
  const observerCallbacks = [];
  const storageListeners = new Set();
  const runtimeListeners = new Set();
  const storageState = { 'localcache.next.state.v1': { globalEnabled: true, siteOverrides: {} } };
  const document = {
    readyState,
    documentElement: { hasAttribute: () => false },
    scripts: [],
    querySelector: () => null,
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {}
  };
  const navigation = {
    requestStart: 2,
    responseStart: 102,
    startTime: 0,
    domContentLoadedEventEnd: 500,
    loadEventEnd: 900
  };
  const performance = {
    getEntriesByType(type) {
      if (type === 'navigation') return [navigation];
      if (type === 'paint') return [{ name: 'first-contentful-paint', startTime: 350 }];
      if (type === 'resource') return [
        { transferSize: 1_024, initiatorType: 'script' },
        { transferSize: 2_048, initiatorType: 'img' },
        { transferSize: 512, initiatorType: 'fetch' }
      ];
      return [];
    }
  };
  class FakePerformanceObserver {
    constructor(callback) { this.callback = callback; observerCallbacks.push(this); }
    observe(options) { this.options = options; }
    disconnect() { this.disconnected = true; }
  }
  const globalObject = {
    performance,
    document,
    location: { protocol: 'https:', hostname: 'www.example.com', pathname },
    browser: {
      runtime: {
        sendMessage: async (message) => { sent.push(structuredClone(message)); return { ok: true }; },
        onMessage: { addListener: (listener) => runtimeListeners.add(listener), removeListener: (listener) => runtimeListeners.delete(listener) }
      },
      storage: {
        local: { async get(key) { return { [key]: structuredClone(storageState[key]) }; } },
        onChanged: {
          addListener: (listener) => storageListeners.add(listener),
          removeListener: (listener) => storageListeners.delete(listener)
        }
      }
    },
    PerformanceObserver: FakePerformanceObserver,
    setTimeout(callback, delay) { const timer = { callback, delay, cleared: false }; timers.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.cleared = true; },
    addEventListener(type, callback) { listeners.set(type, callback); },
    removeEventListener(type) { listeners.delete(type); },
    console
  };
  const context = vm.createContext(globalObject);
  return { context, sent, timers, listeners, observerCallbacks, storageListeners, runtimeListeners, storageState, globalObject };
}

async function runFlush(context) {
  vm.runInContext(source, context.context);
  const timer = context.timers.find((item) => item.delay === 5_000);
  assert.ok(timer, 'a bounded initial observation timer is scheduled');
  await timer.callback();
  await Promise.resolve();
  return context.sent;
}

test('observer emits only coarse performance, error and allowlisted technology summaries', async () => {
  const context = makeContext();
  vm.runInContext(source, context.context);
  const observers = context.observerCallbacks;
  const lcp = observers.find((observer) => observer.options.type === 'largest-contentful-paint');
  const cls = observers.find((observer) => observer.options.type === 'layout-shift');
  const event = observers.find((observer) => observer.options.type === 'event');
  const longtask = observers.find((observer) => observer.options.type === 'longtask');
  lcp.callback({ getEntries: () => [{ startTime: 880, size: 500_000, url: 'https://cdn.example.com/secret.jpg?token=secret' }] });
  cls.callback({ getEntries: () => [{ hadRecentInput: false, value: 0.04 }] });
  event.callback({ getEntries: () => [{ interactionId: 3, duration: 90 }] });
  longtask.callback({ getEntries: () => [{ duration: 80 }] });
  const errorListener = context.listeners.get('error');
  const rejectionListener = context.listeners.get('unhandledrejection');
  errorListener({ target: {} });
  errorListener({});
  rejectionListener({ reason: 'private user-entered text' });
  const timer = context.timers.find((item) => item.delay === 5_000);
  await timer.callback();
  await Promise.resolve();

  assert.equal(context.sent.length, 1);
  const message = context.sent[0];
  assert.equal(message.type, 'site-insights:record');
  assert.equal(message.snapshot.metrics.ttfbMs, 102);
  assert.equal(message.snapshot.metrics.fcpMs, 350);
  assert.equal(message.snapshot.metrics.lcpMs, 880);
  assert.equal(message.snapshot.metrics.cls, 0.04);
  assert.equal(message.snapshot.metrics.inpMs, 90);
  assert.equal(message.snapshot.counts.resources, 3);
  assert.equal(message.snapshot.counts.scriptResources, 1);
  assert.equal(message.snapshot.counts.imageResources, 1);
  assert.equal(message.snapshot.counts.fetchResources, 1);
  assert.equal(message.snapshot.counts.transferBytes, 3_584);
  assert.equal(message.snapshot.counts.failedResources, 1);
  assert.equal(message.snapshot.counts.scriptErrors, 1);
  assert.equal(message.snapshot.counts.unhandledRejections, 1);
  assert.equal(message.snapshot.counts.longTasks, 1);
  assert.equal(JSON.stringify(message).includes('secret'), false);
  assert.equal(JSON.stringify(message).includes('private user-entered text'), false);
  assert.equal(Object.hasOwn(message.snapshot, 'url'), false);
});

test('observer skips sensitive paths before installing performance and error observers', () => {
  const context = makeContext({ pathname: '/account/login' });
  vm.runInContext(source, context.context);
  assert.equal(context.observerCallbacks.length, 0);
  assert.equal(context.timers.length, 0);
});

test('observer does not install twice in the same page context', () => {
  const context = makeContext();
  vm.runInContext(source, context.context);
  const observers = context.observerCallbacks.length;
  vm.runInContext(source, context.context);
  assert.equal(context.observerCallbacks.length, observers);
  assert.equal(context.timers.length, 2);
});


test('observer groups event entries by interaction before estimating the slowest interaction', async () => {
  const context = makeContext();
  vm.runInContext(source, context.context);
  const event = context.observerCallbacks.find((observer) => observer.options.type === 'event');
  event.callback({ getEntries: () => [
    { interactionId: 1, duration: 72 },
    { interactionId: 1, duration: 110 },
    { interactionId: 2, duration: 88 }
  ] });
  const timer = context.timers.find((item) => item.delay === 5_000);
  await timer.callback();
  await Promise.resolve();
  assert.equal(context.sent[0].snapshot.metrics.inpMs, 110);
});

test('observer disconnects immediately when global or per-site LocalCache is paused', async () => {
  const context = makeContext();
  vm.runInContext(source, context.context);
  context.storageListeners.forEach((listener) => listener({
    'localcache.next.state.v1': { newValue: { globalEnabled: true, siteOverrides: { 'www.example.com': false } } }
  }, 'local'));
  assert.equal(context.observerCallbacks.every((observer) => observer.disconnected), true);
  const timer = context.timers.find((item) => item.delay === 5_000);
  await timer.callback();
  assert.equal(context.sent.length, 0);
  assert.equal(context.runtimeListeners.size, 0);
});


test('estimated INP ignores one highest-latency interaction per fifty observed interactions', async () => {
  const context = makeContext();
  vm.runInContext(source, context.context);
  const event = context.observerCallbacks.find((observer) => observer.options.type === 'event');
  event.callback({ getEntries: () => Array.from({ length: 51 }, (_, index) => ({
    interactionId: index + 1,
    duration: index === 0 ? 300 : 150 - index
  })) });
  const timer = context.timers.find((item) => item.delay === 5_000);
  await timer.callback();
  await Promise.resolve();
  assert.equal(context.sent[0].snapshot.metrics.inpMs, 149);
});


test('observer removes its runtime stop listener after a completed sample', async () => {
  const context = makeContext();
  vm.runInContext(source, context.context);
  assert.equal(context.runtimeListeners.size, 1);
  const timer = context.timers.find((item) => item.delay === 5_000);
  await timer.callback();
  await Promise.resolve();
  assert.equal(context.runtimeListeners.size, 0);
  assert.equal(context.storageListeners.size, 0);
});
