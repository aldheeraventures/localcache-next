import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchAndPrepareFilterSource,
  loadBuiltInRuleCatalog,
  getFilterSourcePermissionPattern,
  getManagedFilterRuleBounds,
  getMatchedRuleDiagnostics,
  requiresFilterSourceReview,
  applyFilterSourceUpdatePolicy,
  syncFilterSourceRules
} from '../src/protection/filter-source-manager.js';
import { parseFilterSource, buildFilterSourceRules } from '../src/protection/filter-parser.js';

function response(text, { status = 200, contentType = 'text/plain', headers = {} } = {}) {
  const bytes = new TextEncoder().encode(text);
  const map = { 'content-type': contentType, 'content-length': String(bytes.length), ...headers };
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get(name) { return map[name.toLowerCase()] ?? null; } },
    async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); }
  };
}

function fakeDnr(initial = []) {
  const calls = [];
  const rules = [...initial];
  return {
    calls, rules,
    async getDynamicRules() { return [...rules]; },
    async updateDynamicRules(diff) {
      calls.push(structuredClone(diff));
      const remove = new Set(diff.removeRuleIds ?? []);
      const next = rules.filter((rule) => !remove.has(rule.id));
      next.push(...(diff.addRules ?? []));
      rules.splice(0, rules.length, ...next);
    }
  };
}

function enabledState({ globalEnabled = true, ads = true, scope = 'all-sites', protectedSites = [] } = {}) {
  return { globalEnabled, protectedSites, siteOverrides: {}, preferences: { adAndTrackerProtection: ads, protectionScope: scope } };
}

function sampleSource(slot = 0, enabled = true) {
  const parsed = parseFilterSource('ads.example.com\n||metrics.example.net^$script,third-party');
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', slot,
    url: 'https://filters.example.org/list.txt', name: 'Sample source', enabled,
    rules: buildFilterSourceRules(parsed, slot), domainCount: 2, unsupportedLineCount: 0,
    ignoredLineCount: 0, lastCheckedAt: null, lastUpdatedAt: null,
    etag: null, lastModified: null, contentHash: null, lastError: null
  };
}

test('permission pattern is restricted to the HTTPS source origin', () => {
  assert.equal(getFilterSourcePermissionPattern('https://filters.example.org/a/list.txt'), 'https://filters.example.org/*');
  assert.throws(() => getFilterSourcePermissionPattern('http://filters.example.org/list.txt'));
});

test('fetcher requests without cookies, rejects redirects and stores ETag/hash/parsed rules', async () => {
  let request;
  const prepared = await fetchAndPrepareFilterSource({
    url: 'https://filters.example.org/list.txt', slot: 0, name: 'My filters',
    fetchImpl: async (url, options) => { request = { url, options }; return response('0.0.0.0 ads.example.com\n||metrics.example.net^$script'); }
  });
  assert.equal(request.options.credentials, 'omit');
  assert.equal(request.options.redirect, 'error');
  assert.equal(request.options.cache, 'no-store');
  assert.equal(prepared.name, 'My filters');
  assert.equal(prepared.enabled, false);
  assert.equal(prepared.domainCount, 2);
  assert.match(prepared.contentHash, /^[a-f0-9]{64}$/);
  assert.equal(prepared.rules[0].action.type, 'block');
});

test('fetcher rejects HTML, unsupported-only content and oversized content', async () => {
  await assert.rejects(fetchAndPrepareFilterSource({ url: 'https://filters.example.org/list.txt', slot: 0, fetchImpl: async () => response('<html/>', { contentType: 'text/html' }) }), /HTML/);
  await assert.rejects(fetchAndPrepareFilterSource({ url: 'https://filters.example.org/list.txt', slot: 0, fetchImpl: async () => response('||ads.example.com^$important') }), /No supported/);
  await assert.rejects(fetchAndPrepareFilterSource({ url: 'https://filters.example.org/list.txt', slot: 0, fetchImpl: async () => response('0.0.0.0 ads.example.com', { headers: { 'content-length': '2000000' } }) }), /larger/);
});

test('304 response keeps last-known-good rules and only updates checked time', async () => {
  const old = sampleSource(0, true);
  old.etag = '"v1"';
  const updated = await fetchAndPrepareFilterSource({
    source: old,
    fetchImpl: async (_url, options) => {
      assert.equal(options.headers['If-None-Match'], '"v1"');
      return response('', { status: 304 });
    },
    now: () => new Date('2026-12-22T12:00:00.000Z')
  });
  assert.deepEqual(updated.rules, old.rules);
  assert.equal(updated.contentHash, old.contentHash);
  assert.equal(updated.lastCheckedAt, '2026-12-22T12:00:00.000Z');
});

test('all-sites sync installs only enabled source rules when global Ads protection is on', async () => {
  const unrelated = { id: 777, priority: 1, action: { type: 'block' }, condition: { urlFilter: '||unrelated.example/' } };
  const dnr = fakeDnr([unrelated]);
  const browserApi = { declarativeNetRequest: dnr };
  const status = await syncFilterSourceRules(browserApi, enabledState({ scope: 'all-sites' }), { sources: [sampleSource(0, true), sampleSource(1, false)] });
  assert.equal(status.active, 2);
  assert.equal(status.enabledSources, 1);
  assert.ok(dnr.rules.some((rule) => rule.id === 777));
  assert.equal(dnr.rules.filter((rule) => rule.id >= 2_000_000).length, 2);
});

test('sync removes source rules if Ads category or global protection is off', async () => {
  const source = sampleSource();
  const dnr = fakeDnr(source.rules);
  const browserApi = { declarativeNetRequest: dnr };
  await syncFilterSourceRules(browserApi, enabledState({ ads: false, scope: 'all-sites' }), { sources: [source] });
  assert.equal(dnr.rules.length, 0);
  await syncFilterSourceRules(browserApi, enabledState({ scope: 'all-sites' }), { sources: [source] });
  assert.equal(dnr.rules.length, 2);
  const status = await syncFilterSourceRules(browserApi, enabledState({ globalEnabled: false, scope: 'all-sites' }), { sources: [source] });
  assert.equal(dnr.rules.length, 0);
  assert.equal(status.permissionRequired, false);
});

test('sync is idempotent and preserves rules outside the source-owned ID range', async () => {
  const unrelated = { id: 1_000_001, priority: 1000, action: { type: 'allowAllRequests' }, condition: { requestDomains: ['paused.example.com'], resourceTypes: ['main_frame'] } };
  const dnr = fakeDnr([unrelated]);
  const browserApi = { declarativeNetRequest: dnr };
  const state = { sources: [sampleSource()] };
  await syncFilterSourceRules(browserApi, enabledState({ scope: 'all-sites' }), state);
  const count = dnr.calls.length;
  await syncFilterSourceRules(browserApi, enabledState({ scope: 'all-sites' }), state);
  assert.equal(dnr.calls.length, count);
  assert.ok(dnr.rules.some((rule) => rule.id === unrelated.id));
  assert.deepEqual(getManagedFilterRuleBounds(), { start: 2_000_001, end: 2_004_000 });
});

test('matched-rule diagnostics map custom IDs to source names without returning request URLs', async () => {
  const source = sampleSource();
  const matched = await getMatchedRuleDiagnostics({
    declarativeNetRequest: { async getMatchedRules(filter) {
      assert.deepEqual(filter, { tabId: 22 });
      return { rulesMatchedInfo: [{ rule: { ruleId: source.rules[0].id, rulesetId: '_dynamic' }, tabId: 22, timeStamp: 1_800_000_000_000 }] };
    } }
  }, 22, [source]);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].label, source.name);
  assert.equal(matched[0].ruleId, source.rules[0].id);
  assert.equal('url' in matched[0], false);
});

test('matched-rule diagnostics fail clearly for missing tab or unsupported API', async () => {
  await assert.rejects(getMatchedRuleDiagnostics({}, -1), /Open the dashboard/);
  await assert.rejects(getMatchedRuleDiagnostics({}, 1), /does not provide/);
});

test('sync with a failed dynamic update keeps the prior rules intact', async () => {
  const existing = sampleSource(0, true);
  const next = structuredClone(existing);
  next.rules[0].condition.requestDomains = ['changed.example.org'];
  const dnr = {
    rules: structuredClone(existing.rules),
    async getDynamicRules() { return structuredClone(this.rules); },
    async updateDynamicRules() { throw new Error('simulated atomic DNR failure'); }
  };
  const browserApi = { declarativeNetRequest: dnr, permissions: { async contains() { return true; } } };
  await assert.rejects(syncFilterSourceRules(browserApi, enabledState(), { sources: [next] }), /simulated atomic DNR failure/);
  assert.deepEqual(dnr.rules, existing.rules);
});

test('matched-rule diagnostics distinguish built-in allow exceptions from blockers', async () => {
  const matched = await getMatchedRuleDiagnostics({
    declarativeNetRequest: { async getMatchedRules() {
      return { rulesMatchedInfo: [
        { rule: { ruleId: 1, rulesetId: 'ruleset_ads_trackers' }, timeStamp: 1_800_000_000_000 },
        { rule: { ruleId: 3, rulesetId: 'ruleset_ads_trackers' }, timeStamp: 1_800_000_000_100 }
      ] };
    } }
  }, 9);
  assert.equal(matched.find((item) => item.ruleId === 1).action, 'allow');
  assert.equal(matched.find((item) => item.ruleId === 3).action, 'block');
});


test('changed sources with skipped exceptions are disabled for renewed review', () => {
  const existing = { enabled: true, contentHash: 'a'.repeat(64) };
  assert.equal(requiresFilterSourceReview(existing, { contentHash: 'b'.repeat(64), exceptionLineCount: 1 }), true);
  assert.equal(requiresFilterSourceReview(existing, { contentHash: 'a'.repeat(64), exceptionLineCount: 1 }), false);
  assert.equal(requiresFilterSourceReview(existing, { contentHash: 'b'.repeat(64), exceptionLineCount: 0 }), true, 'any changed enabled source requires a fresh user review');
  assert.equal(requiresFilterSourceReview({ ...existing, enabled: false }, { contentHash: 'b'.repeat(64), exceptionLineCount: 1 }), false);
});


test('matched-rule diagnostics classify dynamic allowAllRequests site-pause rules accurately', async () => {
  const matched = await getMatchedRuleDiagnostics({
    declarativeNetRequest: {
      async getMatchedRules() {
        return { rulesMatchedInfo: [{ rule: { ruleId: 1_000_001, rulesetId: '_dynamic' }, tabId: 9, timeStamp: 1_800_000_000_000 }] };
      },
      async getDynamicRules() {
        return [{ id: 1_000_001, priority: 1000, action: { type: 'allowAllRequests' }, condition: { requestDomains: ['paused.example.com'], resourceTypes: ['main_frame'] } }];
      }
    }
  }, 9);
  assert.equal(matched[0].label, 'Per-site pause exemption');
  assert.equal(matched[0].action, 'allow');
  assert.equal(matched[0].actionType, 'allowAllRequests');
});

test('matched-rule diagnostics do not guess actions for unknown rulesets', async () => {
  const matched = await getMatchedRuleDiagnostics({
    declarativeNetRequest: {
      async getMatchedRules() { return { rulesMatchedInfo: [{ rule: { ruleId: 888, rulesetId: 'other_rules' } }] }; },
      async getDynamicRules() { return []; }
    }
  }, 9);
  assert.equal(matched[0].action, 'unknown');
  assert.equal(matched[0].actionType, 'unknown');
});


test('source fetch stores user-provided publisher/license details and a bounded sorted domain preview', async () => {
  const input = Array.from({ length: 55 }, (_, index) => `d${String(index).padStart(2, '0')}.example.net`).join('\n');
  const prepared = await fetchAndPrepareFilterSource({
    url: 'https://filters.example.org/list.txt', slot: 0,
    details: { publisher: 'Example Maintainer', publisherUrl: 'https://publisher.example.org', license: 'CC0', licenseUrl: 'https://publisher.example.org/license' },
    fetchImpl: async () => response(input)
  });
  assert.equal(prepared.publisher, 'Example Maintainer');
  assert.equal(prepared.license, 'CC0');
  assert.equal(prepared.reviewStatus, 'unreviewed');
  assert.equal(prepared.domainPreview.length, 40);
  assert.equal(prepared.domainPreview[0], 'd00.example.net');
  assert.equal(prepared.domainPreview.at(-1), 'd39.example.net');
});

test('changed source content resets user review state', async () => {
  const old = sampleSource();
  old.contentHash = 'a'.repeat(64);
  old.reviewStatus = 'reviewed-by-user';
  old.reviewedAt = '2026-12-22T10:00:00.000Z';
  const updated = await fetchAndPrepareFilterSource({
    source: old,
    fetchImpl: async () => response('new-ad.example.net')
  });
  assert.equal(updated.reviewStatus, 'unreviewed');
  assert.equal(updated.reviewedAt, null);
});

test('built-in rule catalog reads only packaged extension JSON and maps ruleset labels', async () => {
  const urls = [];
  const catalog = await loadBuiltInRuleCatalog({ getURL: (path) => `chrome-extension://localcache/${path}` }, async (url) => {
    urls.push(url);
    return { ok: true, async json() { return [{ id: urls.length, priority: 1, action: { type: 'block' }, condition: { requestDomains: ['ads.example.com'], resourceTypes: ['script'] } }]; } };
  });
  assert.equal(catalog.length, 2);
  assert.equal(catalog[0].rulesetId, 'ruleset_ads_trackers');
  assert.equal(catalog[1].rulesetId, 'ruleset_cryptominers');
  assert.equal(urls.length, 2);
  assert.ok(urls.every((url) => url.startsWith('chrome-extension://localcache/')));
});

test('matched diagnostics explain exact conditions without returning actual request URLs', async () => {
  const source = sampleSource();
  source.reviewStatus = 'reviewed-by-user';
  const matched = await getMatchedRuleDiagnostics({
    declarativeNetRequest: {
      async getMatchedRules() { return { rulesMatchedInfo: [{ rule: { ruleId: source.rules[0].id, rulesetId: '_dynamic' }, timeStamp: 1_800_000_000_000 }] }; },
      async getDynamicRules() { return source.rules; }
    }
  }, 22, [source]);
  assert.match(matched[0].explanation, /Blocks a request/);
  assert.match(matched[0].conditionSummary, /Destination domain: metrics.example.net/);
  assert.equal(matched[0].sourceStatus, 'Reviewed by you');
  assert.equal('url' in matched[0], false);
  assert.equal('requestUrl' in matched[0], false);
});

test('matched diagnostics include packaged static rule conditions when metadata is supplied', async () => {
  const staticRule = { id: 10, priority: 1, action: { type: 'block' }, condition: { requestDomains: ['ad.example.net'], resourceTypes: ['script', 'image'], domainType: 'thirdParty' } };
  const matched = await getMatchedRuleDiagnostics({
    declarativeNetRequest: { async getMatchedRules() { return { rulesMatchedInfo: [{ rule: { ruleId: 10, rulesetId: 'ruleset_ads_trackers' } }] }; } }
  }, 5, [], [{ rulesetId: 'ruleset_ads_trackers', label: 'Built-in Ads & trackers', rule: staticRule }]);
  assert.equal(matched[0].label, 'Built-in Ads & trackers');
  assert.match(matched[0].conditionSummary, /ad.example.net/);
  assert.match(matched[0].conditionSummary, /Resource types: script, image/);
  assert.match(matched[0].conditionSummary, /Third-party requests only/);
});


test('changed enabled source is disabled until reviewed, while unchanged content keeps state', () => {
  const existing = {
    enabled: true,
    contentHash: 'a'.repeat(64),
    reviewStatus: 'reviewed-by-user',
    reviewedAt: '2026-12-22T10:00:00.000Z'
  };
  const changed = applyFilterSourceUpdatePolicy(existing, {
    enabled: true,
    contentHash: 'b'.repeat(64),
    reviewStatus: 'unreviewed',
    reviewedAt: null,
    exceptionLineCount: 0,
    lastError: null
  });
  assert.equal(changed.enabled, false);
  assert.equal(changed.reviewStatus, 'unreviewed');
  assert.equal(changed.reviewedAt, null);
  assert.match(changed.lastError, /Disabled after the list content changed/);

  const unchanged = applyFilterSourceUpdatePolicy(existing, {
    enabled: true,
    contentHash: 'a'.repeat(64),
    reviewStatus: 'reviewed-by-user',
    reviewedAt: existing.reviewedAt,
    exceptionLineCount: 0,
    lastError: null
  });
  assert.equal(unchanged.enabled, true);
  assert.equal(unchanged.reviewStatus, 'reviewed-by-user');
  assert.equal(unchanged.lastError, null);
});

test('changed disabled source stays disabled and resets review without adding an enabled-source warning', () => {
  const result = applyFilterSourceUpdatePolicy(
    { enabled: false, contentHash: 'a'.repeat(64) },
    { enabled: false, contentHash: 'b'.repeat(64), reviewStatus: 'reviewed-by-user', reviewedAt: '2026-12-22T10:00:00.000Z', lastError: null }
  );
  assert.equal(result.enabled, false);
  assert.equal(result.reviewStatus, 'unreviewed');
  assert.equal(result.reviewedAt, null);
  assert.equal(result.lastError, null);
});


test('selected-site custom filter rules are scoped to protected top-level domains', async () => {
  const source = sampleSource(0, true);
  const dnr = fakeDnr();
  const status = await syncFilterSourceRules({ declarativeNetRequest: dnr }, enabledState({ scope: 'selected-sites', protectedSites: ['example.com'] }), { sources: [source] });
  assert.equal(status.active, 2);
  assert.ok(dnr.rules.every((rule) => rule.condition.topDomains.includes('example.com')));
  assert.equal(status.permissionRequired, false);
});

test('selected-site custom rules exclude paused subdomains and do not install globally without a selected site', async () => {
  const source = sampleSource(0, true);
  const dnr = fakeDnr();
  const state = enabledState({ scope: 'selected-sites', protectedSites: ['example.com'] });
  state.siteOverrides = { 'shop.example.com': false };
  await syncFilterSourceRules({ declarativeNetRequest: dnr }, state, { sources: [source] });
  assert.ok(dnr.rules.every((rule) => rule.condition.excludedTopDomains.includes('shop.example.com')));
  const empty = fakeDnr();
  const status = await syncFilterSourceRules({ declarativeNetRequest: empty }, enabledState({ scope: 'selected-sites', protectedSites: [] }), { sources: [source] });
  assert.equal(empty.rules.length, 0);
  assert.equal(status.siteSelectionRequired, true);
});

test('filter-source rule sync does not query host permissions because DNR scope is explicit in rule conditions', async () => {
  const source = sampleSource(0, true);
  const dnr = fakeDnr();
  let checked = false;
  const browserApi = { declarativeNetRequest: dnr, permissions: { async contains() { checked = true; return false; } } };
  await syncFilterSourceRules(browserApi, enabledState({ scope: 'all-sites' }), { sources: [source] });
  assert.equal(checked, false);
  assert.equal(dnr.rules.length, source.rules.length);
});


test('unchanged filter content preserves a reviewed automatic-update schedule', async () => {
  const content = 'ads.example.com\n||metrics.example.net^$script,third-party';
  const initial = await fetchAndPrepareFilterSource({
    url: 'https://filters.example.org/list.txt', slot: 0,
    fetchImpl: async () => response(content)
  });
  const scheduled = {
    ...initial,
    enabled: true,
    reviewStatus: 'reviewed-by-user',
    reviewedAt: '2026-12-22T10:00:00.000Z',
    autoUpdate: true,
    updateIntervalDays: 14,
    nextUpdateAt: '2027-01-05T10:00:00.000Z',
    lastAutoUpdateAt: '2026-12-08T10:00:00.000Z',
    updateFailureCount: 2
  };
  const updated = await fetchAndPrepareFilterSource({
    source: scheduled,
    fetchImpl: async () => response(content)
  });
  assert.equal(updated.enabled, true);
  assert.equal(updated.reviewStatus, 'reviewed-by-user');
  assert.equal(updated.autoUpdate, true);
  assert.equal(updated.updateIntervalDays, 14);
  assert.equal(updated.nextUpdateAt, scheduled.nextUpdateAt);
  assert.equal(updated.lastAutoUpdateAt, scheduled.lastAutoUpdateAt);
  assert.equal(updated.updateFailureCount, 2);
});
