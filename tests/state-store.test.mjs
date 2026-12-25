import test from 'node:test';
import assert from 'node:assert/strict';
import { StateStore } from '../src/core/state-store.js';
import { STATE_KEY, createDefaultState } from '../src/shared/constants.js';

function mockStorage(initial = {}) {
  const data = structuredClone(initial);
  return {
    data,
    async get(key) { return { [key]: this.data[key] }; },
    async set(values) { Object.assign(this.data, structuredClone(values)); }
  };
}

test('store initializes schema-versioned defaults', async () => {
  const storage = mockStorage();
  const store = new StateStore(storage);
  const state = await store.read();
  assert.equal(state.schemaVersion, 3);
  assert.equal(state.globalEnabled, true);
  assert.equal(storage.data[STATE_KEY].schemaVersion, 3);
});

test('store preserves stored preferences and applies defaults', async () => {
  const stored = createDefaultState();
  stored.globalEnabled = false;
  const store = new StateStore(mockStorage({ [STATE_KEY]: stored }));
  const state = await store.read();
  assert.equal(state.globalEnabled, false);
  assert.equal(state.preferences.popupProtectionMode, 'enforce');
});


test('store migrates v1 settings to v3 without losing preferences and preserves legacy all-sites protection', async () => {
  const v1 = createDefaultState();
  v1.schemaVersion = 1;
  v1.globalEnabled = false;
  v1.siteOverrides = { 'example.com': false };
  v1.preferences.adAndTrackerProtection = true;
  delete v1.preferences.cryptominerProtection;
  v1.activity = [{ id: 'legacy', message: 'kept', kind: 'notice', timestamp: Date.now() }];
  const storage = mockStorage({ [STATE_KEY]: v1 });
  const store = new StateStore(storage);
  const migrated = await store.read();
  assert.equal(migrated.schemaVersion, 3);
  assert.equal(migrated.globalEnabled, false);
  assert.deepEqual(migrated.siteOverrides, { 'example.com': false });
  assert.equal(migrated.preferences.adAndTrackerProtection, true);
  assert.equal(migrated.preferences.cryptominerProtection, true);
  assert.equal(migrated.activity[0].message, 'kept');
  assert.equal(storage.data[STATE_KEY].schemaVersion, 3);
});

test('store update is isolated and persists returned draft', async () => {
  const storage = mockStorage();
  const store = new StateStore(storage);
  await store.update((draft) => { draft.globalEnabled = false; return draft; });
  assert.equal((await store.read()).globalEnabled, false);
});

test('activity entries are bounded and newest first', async () => {
  const storage = mockStorage();
  const store = new StateStore(storage);
  for (let index = 0; index < 105; index += 1) {
    await store.appendActivity({ kind: 'test', message: `entry-${index}` });
  }
  const state = await store.read();
  assert.equal(state.activity.length, 100);
  assert.equal(state.activity[0].message, 'entry-104');
  assert.equal(state.activity.at(-1).message, 'entry-5');
});

test('concurrent updates are serialized without lost writes', async () => {
  const store = new StateStore(mockStorage());
  await Promise.all(Array.from({ length: 20 }, (_, index) => store.update((draft) => {
    draft.activity.push({ id: String(index), message: `n-${index}` });
    return draft;
  })));
  const state = await store.read();
  assert.equal(state.activity.length, 20);
});

test('stored settings are sanitized before returning to the UI', async () => {
  const stored = createDefaultState();
  stored.globalEnabled = 'yes';
  stored.siteOverrides = { 'good.example': false, '*.bad.example': false, 'https://bad.example/path': false };
  stored.preferences.optimizationMode = 'unreviewed';
  stored.activity = [{ id: 'ok', message: 'valid' }, { id: 1, message: 10 }, 'not-an-object'];
  const store = new StateStore(mockStorage({ [STATE_KEY]: stored }));
  const state = await store.read();
  assert.equal(state.globalEnabled, true);
  assert.deepEqual(state.siteOverrides, { 'good.example': false });
  assert.equal(state.preferences.optimizationMode, 'automatic');
  assert.equal(state.activity.length, 1);
  assert.equal(state.activity[0].message, 'valid');
});


test('store refuses to overwrite data from a newer schema version', async () => {
  const future = createDefaultState();
  future.schemaVersion = 99;
  const storage = mockStorage({ [STATE_KEY]: future });
  const store = new StateStore(storage);
  await assert.rejects(() => store.read(), /newer schema/);
  assert.equal(storage.data[STATE_KEY].schemaVersion, 99);
});


test('store bounds per-site pause preferences to the rule-engine safety limit', async () => {
  const stored = createDefaultState();
  stored.siteOverrides = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`site-${index}.example`, false]));
  const storage = mockStorage({ [STATE_KEY]: stored });
  const store = new StateStore(storage);
  const state = await store.read();
  assert.equal(Object.keys(state.siteOverrides).length, 256);
  await store.write({ ...state, siteOverrides: { ...state.siteOverrides, 'extra.example': false } });
  assert.equal(Object.keys(storage.data[STATE_KEY].siteOverrides).length, 256);
});


test('fresh installs protect all websites by default and retain an empty explicit-site list', async () => {
  const state = await new StateStore(mockStorage()).read();
  assert.equal(state.preferences.protectionScope, 'all-sites');
  assert.deepEqual(state.protectedSites, []);
});

test('legacy profiles preserve an explicit selected-site scope while normalizing categories active', async () => {
  const legacy = createDefaultState();
  legacy.schemaVersion = 2;
  legacy.preferences.adAndTrackerProtection = true;
  legacy.preferences.protectionScope = 'selected-sites';
  legacy.protectedSites = ['example.com'];
  const state = await new StateStore(mockStorage({ [STATE_KEY]: legacy })).read();
  assert.equal(state.schemaVersion, 3);
  assert.equal(state.preferences.protectionScope, 'selected-sites');
  assert.deepEqual(state.protectedSites, []);
});

test('new protected-site list is validated, de-duplicated and bounded', async () => {
  const stored = createDefaultState();
  stored.protectedSites = [...Array.from({ length: 25 }, (_, index) => `site${index}.example.com`), 'bad host', 'SITE0.example.com'];
  const state = await new StateStore(mockStorage({ [STATE_KEY]: stored })).read();
  assert.equal(state.protectedSites.length, 20);
  assert.equal(state.protectedSites[0], 'site0.example.com');
});

test('popup block and allow domains are normalized, deduplicated and bounded', async () => {
  const stored = createDefaultState();
  stored.preferences.popupBlockedDomains = [...Array.from({ length: 55 }, (_, index) => `bad${index}.example`), 'bad0.example', '*.invalid.example', 'https://invalid.example/path'];
  stored.preferences.popupAllowedDomains = ['Login.Example.com', 'login.example.com', 'bad host'];
  const state = await new StateStore(mockStorage({ [STATE_KEY]: stored })).read();
  assert.equal(state.preferences.popupBlockedDomains.length, 50);
  assert.equal(state.preferences.popupBlockedDomains[0], 'bad0.example');
  assert.deepEqual(state.preferences.popupAllowedDomains, ['login.example.com']);
});


test('popup domain rules normalize trailing-dot hostnames during storage sanitation', async () => {
  const storage = mockStorage({
    [STATE_KEY]: {
      schemaVersion: 3,
      preferences: { popupBlockedDomains: ['example.com.', 'example.com'] }
    }
  });
  const store = new StateStore(storage);
  const state = await store.read();
  assert.deepEqual(state.preferences.popupBlockedDomains, ['example.com']);
});
