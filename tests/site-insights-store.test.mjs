import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SiteInsightsStore,
  SITE_INSIGHTS_STORAGE_KEY,
  MAX_SITE_INSIGHTS_SITES,
  MAX_SITE_INSIGHTS_DAYS,
  createDefaultSiteInsightsState,
  isEligibleSiteInsightsHostname,
  recordSiteInsightsSnapshot,
  sanitizeSiteInsightsState,
  summarizeSiteInsights
} from '../src/core/site-insights-store.js';

const snapshot = (overrides = {}) => ({
  metrics: { ttfbMs: 120, fcpMs: 450, lcpMs: 900, inpMs: 75, cls: 0.02, domContentLoadedMs: 600, loadMs: 950 },
  counts: { resources: 30, transferBytes: 120_000, failedResources: 1, scriptErrors: 0, unhandledRejections: 0, longTasks: 2, longTaskDurationMs: 80 },
  technologies: ['react', 'nextjs'],
  ...overrides
});

function fakeStorage(initial = {}) {
  let data = structuredClone(initial);
  return {
    async get(key) { return { [key]: structuredClone(data[key]) }; },
    async set(values) { data = { ...data, ...structuredClone(values) }; },
    async remove(key) { delete data[key]; },
    value() { return structuredClone(data); }
  };
}

test('insights eligibility excludes sensitive, local, IP and reserved hosts', () => {
  assert.equal(isEligibleSiteInsightsHostname('www.example.com'), true);
  for (const hostname of [
    'localhost', 'app.localhost', 'router.home', 'printer.lan', 'service.internal',
    'demo.example.test', '127.0.0.1', '192.168.1.2', 'bank.example.com', 'health.example.com'
  ]) assert.equal(isEligibleSiteInsightsHostname(hostname), false, hostname);
});

test('records bounded daily samples and calculates average performance metrics', () => {
  let state = createDefaultSiteInsightsState();
  const now = new Date(2026, 11, 24, 12).getTime();
  state = recordSiteInsightsSnapshot(state, { hostname: 'www.example.com', snapshot: snapshot(), now });
  state = recordSiteInsightsSnapshot(state, {
    hostname: 'www.example.com',
    snapshot: snapshot({ metrics: { ttfbMs: 220, fcpMs: 650, lcpMs: 1_100, inpMs: 125, cls: 0.04, domContentLoadedMs: 800, loadMs: 1_250 } }),
    now: now + 1_000
  });
  const [site] = summarizeSiteInsights(state, 'www.example.com');
  assert.equal(site.totalSamples, 2);
  assert.equal(site.latest.samples, 2);
  assert.equal(site.latest.metrics.ttfbMs, 170);
  assert.equal(site.latest.metrics.lcpMs, 1_000);
  assert.equal(site.latest.metrics.cls, 0.03);
  assert.equal(site.latest.counts.resources, 60);
  assert.deepEqual(site.latest.technologies, ['react', 'nextjs']);
});

test('does not persist raw URLs, query strings, page text, stack traces or unapproved technology values', () => {
  let state = createDefaultSiteInsightsState();
  state = recordSiteInsightsSnapshot(state, { hostname: 'example.com', snapshot: snapshot(), now: Date.now() });
  const serialized = JSON.stringify(state);
  for (const forbidden of ['https://', '?token=', 'stack', 'password', 'pageText', 'example-plugin']) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  assert.throws(() => recordSiteInsightsSnapshot(state, {
    hostname: 'example.com', snapshot: snapshot({ technologies: ['unapproved-framework'] }), now: Date.now()
  }), /snapshot is invalid/);
});

test('rejects malformed snapshot values and ignores unsupported schema data', () => {
  const invalid = snapshot({ counts: { ...snapshot().counts, transferBytes: -10 } });
  assert.throws(() => recordSiteInsightsSnapshot(createDefaultSiteInsightsState(), {
    hostname: 'example.com', snapshot: invalid, now: Date.now()
  }), /snapshot is invalid/);
  assert.deepEqual(sanitizeSiteInsightsState({ schemaVersion: 99, sites: [] }).sites, []);
  assert.deepEqual(sanitizeSiteInsightsState({ schemaVersion: 1, sites: [], secrets: 'x' }).sites, []);
});

test('bounds site count and daily history', () => {
  let state = createDefaultSiteInsightsState();
  const start = new Date(2026, 0, 1, 12).getTime();
  for (let day = 0; day < MAX_SITE_INSIGHTS_DAYS + 5; day++) {
    state = recordSiteInsightsSnapshot(state, {
      hostname: 'example.com', snapshot: snapshot(), now: start + day * 86_400_000
    });
  }
  assert.equal(state.sites[0].days.length, MAX_SITE_INSIGHTS_DAYS);
  for (let index = 0; index < MAX_SITE_INSIGHTS_SITES + 2; index++) {
    state = recordSiteInsightsSnapshot(state, {
      hostname: `site${index}.example.net`, snapshot: snapshot(), now: start
    });
  }
  assert.equal(state.sites.length, MAX_SITE_INSIGHTS_SITES);
});

test('storage store serializes concurrent site updates and supports clearing', async () => {
  const storage = fakeStorage();
  const store = new SiteInsightsStore(storage);
  await Promise.all(Array.from({ length: 5 }, (_, index) => store.record({
    hostname: 'example.com', snapshot: snapshot(), now: new Date(2026, 11, 24, 12 + index).getTime()
  })));
  const state = await store.read();
  assert.equal(summarizeSiteInsights(state)[0].totalSamples, 5);
  assert.ok(storage.value()[SITE_INSIGHTS_STORAGE_KEY]);
  await store.clear();
  assert.equal(storage.value()[SITE_INSIGHTS_STORAGE_KEY], undefined);
  assert.deepEqual((await store.read()).sites, []);
});
