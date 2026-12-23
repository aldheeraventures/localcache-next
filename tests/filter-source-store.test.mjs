import test from 'node:test';
import assert from 'node:assert/strict';
import { FilterSourceStore, sanitizeFilterSourceState, validateFilterSourceUrl, validateFilterMetadataUrl, FILTER_SOURCE_SCHEMA_VERSION } from '../src/protection/filter-source-store.js';
import { buildFilterSourceRules, parseFilterSource } from '../src/protection/filter-parser.js';

function makeMemoryStorage(initial = {}) {
  const data = structuredClone(initial);
  return {
    data,
    async get(key) { return { [key]: data[key] }; },
    async set(value) { Object.assign(data, structuredClone(value)); }
  };
}

function source(id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', slot = 0) {
  const parsed = parseFilterSource('ads.example.com');
  return {
    id, slot, url: 'https://filters.example.org/list.txt', name: 'Sample', enabled: false,
    rules: buildFilterSourceRules(parsed, slot), domainCount: 1, unsupportedLineCount: 0,
    ignoredLineCount: 0, lastCheckedAt: null, lastUpdatedAt: null,
    etag: null, lastModified: null, contentHash: null, lastError: null
  };
}

test('filter-source URLs require HTTPS, no credentials, query, fragment or private host', () => {
  assert.equal(validateFilterSourceUrl('https://filters.example.org/list.txt').hostname, 'filters.example.org');
  for (const value of [
    'http://filters.example.org/list.txt',
    'https://user:pass@filters.example.org/list.txt',
    'https://filters.example.org/list.txt?token=x',
    'https://filters.example.org/list.txt#fragment',
    'https://127.0.0.1/list.txt',
    'https://box.local/list.txt',
    'https://box.internal/list.txt',
    'https://filters.example.org:8443/list.txt',
    'https://filters.example.org./list.txt'
  ]) assert.throws(() => validateFilterSourceUrl(value));
});

test('sanitizer keeps valid sources and strips corrupted or duplicate records', () => {
  const valid = source();
  const invalid = { ...source('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 1), rules: [{ id: 1, priority: 999, action: { type: 'redirect' }, condition: { urlFilter: '*' } }] };
  const state = sanitizeFilterSourceState({ schemaVersion: 1, sources: [valid, invalid, valid] });
  assert.equal(state.sources.length, 1);
  assert.equal(state.sources[0].id, valid.id);
});

test('store serializes concurrent updates without losing either source', async () => {
  const storage = makeMemoryStorage();
  const store = new FilterSourceStore(storage);
  const first = source();
  const second = { ...source('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 1), url: 'https://lists.example.net/custom.txt' };
  await Promise.all([
    store.update((state) => ({ ...state, sources: [...state.sources, first] })),
    store.update((state) => ({ ...state, sources: [...state.sources, second] }))
  ]);
  const saved = await store.read();
  assert.deepEqual(saved.sources.map((item) => item.id).sort(), [first.id, second.id].sort());
});

test('store refuses to read or overwrite a newer or unsupported schema', async () => {
  const key = 'localcache.next.filterSources.v1';
  const storage = makeMemoryStorage({ [key]: { schemaVersion: 5, sources: [{ id: 'keep-me' }] } });
  const store = new FilterSourceStore(storage);
  await assert.rejects(store.read(), /unsupported schema version/);
  await assert.rejects(store.write({ schemaVersion: FILTER_SOURCE_SCHEMA_VERSION, sources: [] }), /changed to an unsupported schema version/);
  assert.deepEqual(storage.data[key], { schemaVersion: 5, sources: [{ id: 'keep-me' }] });
});

test('store refuses malformed schema data rather than silently replacing it with an empty source list', async () => {
  const key = 'localcache.next.filterSources.v1';
  const storage = makeMemoryStorage({ [key]: { schemaVersion: 1, sources: 'corrupt' } });
  const store = new FilterSourceStore(storage);
  await assert.rejects(store.read(), /unsupported schema version/);
  assert.deepEqual(storage.data[key], { schemaVersion: 1, sources: 'corrupt' });
});

test('source URL validation rejects special-use and private DNS suffixes', () => {
  for (const value of [
    'https://service.test/list.txt',
    'https://service.example/list.txt',
    'https://service.invalid/list.txt',
    'https://router.home.arpa/list.txt',
    'https://filters.private/list.txt',
    'https://filters.corp/list.txt',
    'https://filters.intranet/list.txt',
    'https://filters.onion/list.txt',
    'https://127.1/list.txt',
    'https://[::1]/list.txt'
  ]) assert.throws(() => validateFilterSourceUrl(value));
});


test('filter-source schema v1 migrates safely to v4 while preserving rules and deriving a domain preview', async () => {
  const key = 'localcache.next.filterSources.v1';
  const legacy = source();
  const storage = makeMemoryStorage({ [key]: { schemaVersion: 1, sources: [legacy] } });
  const store = new FilterSourceStore(storage);
  const migrated = await store.read();
  assert.equal(migrated.schemaVersion, 4);
  assert.equal(migrated.sources.length, 1);
  assert.deepEqual(migrated.sources[0].domainPreview, ['ads.example.com']);
  assert.equal(migrated.sources[0].publisher, '');
  assert.equal(migrated.sources[0].reviewStatus, 'unreviewed');
  assert.equal(storage.data[key].schemaVersion, 4, 'migration is persisted for future reads');
});

test('filter metadata URLs require safe public HTTPS URLs without query or credentials', () => {
  assert.equal(validateFilterMetadataUrl('https://publisher.example.org/about'), 'https://publisher.example.org/about');
  for (const value of ['http://publisher.example.org', 'https://user:pass@publisher.example.org', 'https://publisher.example.org/?token=x', 'https://127.0.0.1/about', 'https://publisher.local/about']) {
    assert.throws(() => validateFilterMetadataUrl(value));
  }
  assert.equal(validateFilterMetadataUrl(''), '');
});

test('schema v2 preserves publisher/license metadata and only valid domain preview entries', () => {
  const item = { ...source(), publisher: 'Example Maintainer', publisherUrl: 'https://publisher.example.org', license: 'CC0', licenseUrl: 'https://publisher.example.org/license', reviewStatus: 'reviewed-by-user', reviewedAt: '2026-12-22T10:00:00.000Z', domainPreview: ['ads.example.com', 'localhost', 'co.uk'] };
  const result = sanitizeFilterSourceState({ schemaVersion: 2, sources: [item] });
  assert.equal(result.sources[0].publisher, 'Example Maintainer');
  assert.equal(result.sources[0].license, 'CC0');
  assert.deepEqual(result.sources[0].domainPreview, ['ads.example.com']);
  assert.equal(result.sources[0].reviewStatus, 'reviewed-by-user');
});


test('schema v3 migrates to v4 with automatic updates disabled by default', async () => {
  const key = 'localcache.next.filterSources.v1';
  const legacy = { ...source(), enabled: true, reviewStatus: 'reviewed-by-user', reviewedAt: '2026-12-22T10:00:00.000Z' };
  const storage = makeMemoryStorage({ [key]: { schemaVersion: 3, sources: [legacy] } });
  const state = await new FilterSourceStore(storage).read();
  assert.equal(state.schemaVersion, 4);
  assert.equal(state.sources[0].enabled, true);
  assert.equal(state.sources[0].autoUpdate, false);
  assert.equal(state.sources[0].nextUpdateAt, null);
  assert.equal(storage.data[key].schemaVersion, 4);
});
