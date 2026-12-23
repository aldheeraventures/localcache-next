import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  LearningStore,
  LEARNING_KEY,
  MAX_DAILY_NAVIGATIONS,
  createDefaultLearningState,
  isSensitiveLearningHostname,
  shouldExcludeLearningUrl
} from '../src/core/learning-store.js';
import { generateInstallCode, parseInstallCode, encodeBase64Url } from '../src/core/install-code.js';

const cryptoProvider = globalThis.crypto ?? webcrypto;

function mockStorage(initial = {}) {
  const data = structuredClone(initial);
  return {
    data,
    async get(key) { return { [key]: this.data[key] }; },
    async set(values) { Object.assign(this.data, structuredClone(values)); }
  };
}

function makeStore(storage = mockStorage(), code = generateInstallCode(cryptoProvider), now = () => new Date('2026-12-23T12:00:00')) {
  return {
    storage,
    code,
    store: new LearningStore(storage, { getInstallCode: async () => code, cryptoProvider, now })
  };
}

test('learning data is encrypted at rest and cannot be read without the matching Install Code', async () => {
  const { storage, code, store } = makeStore();
  const initial = await store.read();
  assert.equal(initial.enabled, false);
  assert.equal(initial.autoEnroll, false);
  const state = await store.setSiteEnabled('example.com', true);
  await store.setEnabled(true);
  await store.recordNavigation({ hostname: 'example.com', day: '2026-12-23' });

  const persisted = JSON.stringify(storage.data[LEARNING_KEY]);
  assert.equal(persisted.includes('example.com'), false, 'hostname must not be persisted as plaintext');
  assert.equal(persisted.includes('dailyVisits'), false, 'learning fields must be encrypted');
  assert.equal(storage.data[LEARNING_KEY].cipher, 'AES-256-GCM');
  assert.equal(storage.data[LEARNING_KEY].kdf, 'HKDF-SHA-256');
  assert.deepEqual((await store.read()).sites[0].dailyVisits, [{ day: '2026-12-23', count: 1 }]);

  const wrongCodeStore = new LearningStore(storage, {
    getInstallCode: async () => generateInstallCode(cryptoProvider), cryptoProvider
  });
  await assert.rejects(() => wrongCodeStore.read(), /could not unlock.*Install Code/i);
  assert.ok(state.sites.some((site) => site.hostname === 'example.com'));
  assert.equal(storage.data[LEARNING_KEY].ciphertext.length > 0, true);
});


test('automatic enrollment preference is opt-in and remains inside the encrypted learning vault', async () => {
  const { storage, store } = makeStore();
  const initial = await store.read();
  assert.equal(initial.autoEnroll, false);
  const enabled = await store.setAutoEnroll(true);
  assert.equal(enabled.autoEnroll, true);
  assert.equal(JSON.stringify(storage.data[LEARNING_KEY]).includes('autoEnroll'), false);
  assert.equal((await store.read()).autoEnroll, true);
  const disabled = await store.setAutoEnroll(false);
  assert.equal(disabled.autoEnroll, false);
  await assert.rejects(() => store.setAutoEnroll('yes'), /must be a boolean/i);
});

test('learning vault can be re-sealed under an imported Install Code', async () => {
  const { storage, code: oldCode, store } = makeStore();
  await store.setSiteEnabled('example.org', true);
  const newCode = generateInstallCode(cryptoProvider);
  const learning = await store.read({ installCode: oldCode });
  await store.write(learning, { installCode: newCode });

  const restored = new LearningStore(storage, { getInstallCode: async () => newCode, cryptoProvider });
  assert.equal((await restored.read()).sites[0].hostname, 'example.org');
  const oldIdentity = new LearningStore(storage, { getInstallCode: async () => oldCode, cryptoProvider });
  await assert.rejects(() => oldIdentity.read(), /could not unlock/i);
});

test('learning vault authenticates its header and ciphertext', async () => {
  const { storage, code } = makeStore();
  const writer = new LearningStore(storage, { getInstallCode: async () => code, cryptoProvider });
  await writer.setSiteEnabled('sample.example', true);
  const original = structuredClone(storage.data[LEARNING_KEY]);
  storage.data[LEARNING_KEY].nonce = `${original.nonce.startsWith('A') ? 'B' : 'A'}${original.nonce.slice(1)}`;
  await assert.rejects(() => writer.read(), /could not unlock|invalid encoded/i);
  storage.data[LEARNING_KEY] = original;
  storage.data[LEARNING_KEY].ciphertext = `${original.ciphertext.startsWith('A') ? 'B' : 'A'}${original.ciphertext.slice(1)}`;
  await assert.rejects(() => writer.read(), /could not unlock/i);
});

test('learning is off by default and requires explicit global and per-site opt-in', async () => {
  const { store } = makeStore();
  const initial = await store.read();
  assert.deepEqual(initial, { ...createDefaultLearningState(), updatedAt: initial.updatedAt });
  assert.equal(await store.recordNavigation({ hostname: 'example.com', day: '2026-12-23' }), false);
  await store.setSiteEnabled('example.com', true);
  assert.equal(await store.recordNavigation({ hostname: 'example.com', day: '2026-12-23' }), false);
  await store.setEnabled(true);
  assert.equal(await store.recordNavigation({ hostname: 'example.com', day: '2026-12-23' }), true);
  assert.equal((await store.read()).sites[0].dailyVisits[0].count, 1);
});

test('only enrolled exact hostnames are recorded; sibling subdomains are not inherited', async () => {
  const { store } = makeStore();
  await store.setEnabled(true);
  await store.setSiteEnabled('example.com', true);
  assert.equal(await store.recordNavigation({ hostname: 'shop.example.com', day: '2026-12-23' }), false);
  assert.equal(await store.recordNavigation({ hostname: 'example.com', day: '2026-12-23' }), true);
  assert.deepEqual((await store.read()).sites.map((site) => site.hostname), ['example.com']);
});

test('sensitive-looking hostnames and sensitive URL paths are excluded', async () => {
  assert.equal(isSensitiveLearningHostname('bank.example'), true);
  assert.equal(isSensitiveLearningHostname('ordinary-example.com'), false);
  assert.equal(shouldExcludeLearningUrl('https://ordinary-example.com/account/profile'), true);
  assert.equal(shouldExcludeLearningUrl('https://ordinary-example.com/login'), true);
  assert.equal(shouldExcludeLearningUrl('https://ordinary-example.com/payment/confirm'), true);
  assert.equal(shouldExcludeLearningUrl('https://ordinary-example.com/articles/how-to-code'), false);
  assert.equal(shouldExcludeLearningUrl('chrome://settings/'), true);
  assert.equal(shouldExcludeLearningUrl('https://bank.example/'), true);
});

test('navigation count is capped and invalid day buckets are rejected', async () => {
  const { store } = makeStore();
  await store.setEnabled(true);
  await store.setSiteEnabled('example.com', true);
  await store.write({ schemaVersion: 1, enabled: true, sites: [{ hostname: 'example.com', enabled: true, dailyVisits: [{ day: '2026-12-23', count: MAX_DAILY_NAVIGATIONS }] }] });
  assert.equal(await store.recordNavigation({ hostname: 'example.com', day: '2026-12-23' }), false);
  assert.equal((await store.read()).sites[0].dailyVisits[0].count, MAX_DAILY_NAVIGATIONS);
  assert.equal(await store.recordNavigation({ hostname: 'example.com', day: '2026-02-30' }), false);
});

test('daily maintenance is idempotent and removes observations outside retention', async () => {
  const { store } = makeStore();
  await store.write({
    schemaVersion: 1, enabled: true, lastMaintenanceDay: null,
    sites: [{ hostname: 'example.com', enabled: true, dailyVisits: [
      { day: '2026-11-01', count: 3 }, { day: '2026-12-01', count: 2 }, { day: '2026-12-23', count: 1 }
    ] }]
  });
  const first = await store.runDailyMaintenance(new Date('2026-12-23T12:00:00'));
  assert.deepEqual(first.sites[0].dailyVisits.map((item) => item.day), ['2026-12-01', '2026-12-23']);
  const updatedAt = first.updatedAt;
  const second = await store.runDailyMaintenance(new Date('2026-12-23T18:00:00'));
  assert.equal(second.updatedAt, updatedAt, 'repeating the daily pass must not rewrite or inflate state');
});

test('site pause, remove and clear controls retain no removed observations', async () => {
  const { store } = makeStore();
  await store.setEnabled(true);
  await store.setSiteEnabled('example.com', true);
  await store.recordNavigation({ hostname: 'example.com', day: '2026-12-23' });
  await store.setSiteEnabled('example.com', false);
  assert.equal(await store.recordNavigation({ hostname: 'example.com', day: '2026-12-23' }), false);
  await store.removeSite('example.com');
  assert.equal((await store.read()).sites.length, 0);
  await store.setEnabled(true);
  await store.clear();
  const cleared = await store.read();
  assert.equal(cleared.enabled, false);
  assert.deepEqual(cleared.sites, []);
});


test('ad-pattern hints are bounded, encrypted, site-scoped and require explicit feedback', async () => {
  const { storage, store } = makeStore();
  await store.setEnabled(true);
  await store.setSiteEnabled('example.com', true);
  assert.equal(await store.recordAdHint({ hostname: 'shop.example.com', kind: 'ad-marked-frame', day: '2026-12-23' }), false);
  assert.equal(await store.recordAdHint({ hostname: 'example.com', kind: 'ad-marked-frame', day: '2026-12-23' }), true);
  assert.equal(await store.recordAdHint({ hostname: 'example.com', kind: 'ad-marked-frame', day: '2026-12-23' }), true);
  let site = (await store.read()).sites[0];
  assert.deepEqual(site.adSignals[0].dailyObservations, [{ day: '2026-12-23', count: 2 }]);
  assert.equal(site.adSignals[0].feedback, 'unreviewed');
  assert.equal(JSON.stringify(storage.data[LEARNING_KEY]).includes('example.com'), false);
  assert.equal(JSON.stringify(storage.data[LEARNING_KEY]).includes('ad-marked-frame'), false);
  await store.setSignalFeedback({ hostname: 'example.com', signalType: 'ad', kind: 'ad-marked-frame', feedback: 'confirmed-ad' });
  site = (await store.read()).sites[0];
  assert.equal(site.adSignals[0].feedback, 'confirmed-ad');
  assert.equal(await store.recordAdHint({ hostname: 'example.com', kind: 'unknown-kind', day: '2026-12-23' }), false);
});

test('user-reported stubborn ads are represented separately from automatic DOM hints', async () => {
  const { store } = makeStore();
  await store.setEnabled(true);
  await store.setSiteEnabled('example.com', true);
  assert.equal(await store.recordAdHint({ hostname: 'example.com', kind: 'user-reported-ad', day: '2026-12-23' }), true);
  const signal = (await store.read()).sites[0].adSignals[0];
  assert.equal(signal.kind, 'user-reported-ad');
  assert.equal(signal.dailyObservations[0].count, 1);
});

test('multi-target click observations require two exact-correlated targets and preserve user feedback', async () => {
  const { store } = makeStore();
  await store.setEnabled(true);
  await store.setSiteEnabled('example.com', true);
  assert.equal(await store.recordWindowObservation({ hostname: 'example.com', targetCount: 1, day: '2026-12-23' }), false);
  assert.equal(await store.recordWindowObservation({ hostname: 'shop.example.com', targetCount: 2, day: '2026-12-23' }), false);
  assert.equal(await store.recordWindowObservation({ hostname: 'example.com', targetCount: 2, day: '2026-12-23' }), true);
  await store.setSignalFeedback({ hostname: 'example.com', signalType: 'window', kind: 'multiple-targets-one-click', feedback: 'unwanted' });
  const signal = (await store.read()).sites[0].windowSignals[0];
  assert.equal(signal.dailyObservations[0].count, 1);
  assert.equal(signal.maxTargets, 2);
  assert.equal(signal.feedback, 'unwanted');
});

test('authentic encrypted v0.7 learning vault migrates and is re-sealed as v0.8', async () => {
  const { storage, code, store } = makeStore();
  const legacyState = {
    schemaVersion: 1,
    enabled: true,
    lastMaintenanceDay: null,
    updatedAt: '2026-12-23T11:00:00.000Z',
    sites: [{ hostname: 'example.com', enabled: true, dailyVisits: [{ day: '2026-12-23', count: 3 }] }]
  };
  const salt = cryptoProvider.getRandomValues(new Uint8Array(16));
  const nonce = cryptoProvider.getRandomValues(new Uint8Array(12));
  const material = await cryptoProvider.subtle.importKey('raw', parseInstallCode(code), 'HKDF', false, ['deriveKey']);
  const key = await cryptoProvider.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt,
    info: new TextEncoder().encode('LocalCache Next encrypted local learning store v1')
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const header = {
    format: 'localcache-next-learning-vault', version: 1, cipher: 'AES-256-GCM',
    kdf: 'HKDF-SHA-256', salt: encodeBase64Url(salt), nonce: encodeBase64Url(nonce)
  };
  const ciphertext = await cryptoProvider.subtle.encrypt({
    name: 'AES-GCM', iv: nonce,
    additionalData: new TextEncoder().encode(JSON.stringify(header)), tagLength: 128
  }, key, new TextEncoder().encode(JSON.stringify(legacyState)));
  storage.data[LEARNING_KEY] = { ...header, ciphertext: encodeBase64Url(new Uint8Array(ciphertext)) };
  const oldEnvelope = structuredClone(storage.data[LEARNING_KEY]);

  const migrated = await store.read({ installCode: code });
  assert.equal(migrated.schemaVersion, 2);
  assert.deepEqual(migrated.sites[0].dailyVisits, [{ day: '2026-12-23', count: 3 }]);
  assert.deepEqual(migrated.sites[0].adSignals, []);
  assert.deepEqual(migrated.sites[0].windowSignals, []);
  assert.notDeepEqual(storage.data[LEARNING_KEY], oldEnvelope, 'legacy vault is re-encrypted after migration');
  assert.equal(JSON.stringify(storage.data[LEARNING_KEY]).includes('example.com'), false);
  assert.equal((await store.read()).schemaVersion, 2);
});

test('wrong Install Code cannot migrate or overwrite an encrypted v0.7 learning vault', async () => {
  const { storage, code, store } = makeStore();
  const legacyState = { schemaVersion: 1, enabled: true, lastMaintenanceDay: null,
    updatedAt: '2026-12-23T11:00:00.000Z',
    sites: [{ hostname: 'example.com', enabled: true, dailyVisits: [{ day: '2026-12-23', count: 2 }] }] };
  const salt = cryptoProvider.getRandomValues(new Uint8Array(16));
  const nonce = cryptoProvider.getRandomValues(new Uint8Array(12));
  const material = await cryptoProvider.subtle.importKey('raw', parseInstallCode(code), 'HKDF', false, ['deriveKey']);
  const key = await cryptoProvider.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt,
    info: new TextEncoder().encode('LocalCache Next encrypted local learning store v1')
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const header = { format: 'localcache-next-learning-vault', version: 1, cipher: 'AES-256-GCM',
    kdf: 'HKDF-SHA-256', salt: encodeBase64Url(salt), nonce: encodeBase64Url(nonce) };
  const ciphertext = await cryptoProvider.subtle.encrypt({ name: 'AES-GCM', iv: nonce,
    additionalData: new TextEncoder().encode(JSON.stringify(header)), tagLength: 128 },
  key, new TextEncoder().encode(JSON.stringify(legacyState)));
  storage.data[LEARNING_KEY] = { ...header, ciphertext: encodeBase64Url(new Uint8Array(ciphertext)) };
  const original = structuredClone(storage.data[LEARNING_KEY]);
  const wrongStore = new LearningStore(storage, {
    getInstallCode: async () => generateInstallCode(cryptoProvider), cryptoProvider
  });
  await assert.rejects(() => wrongStore.read(), /could not unlock/i);
  assert.deepEqual(storage.data[LEARNING_KEY], original, 'failed migration leaves legacy vault untouched');
});
