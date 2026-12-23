import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEncryptedBackupEnvelope,
  decryptEncryptedBackupEnvelope,
  ENCRYPTED_BACKUP_FORMAT,
  generateInstallCode,
  parseInstallCode
} from '../src/core/install-code.js';
import { InstallIdentityStore, INSTALL_IDENTITY_STORAGE_KEY } from '../src/core/install-identity.js';
import { webcrypto } from 'node:crypto';

const cryptoProvider = globalThis.crypto ?? webcrypto;

function mockStorage(initial = {}) {
  const data = structuredClone(initial);
  return {
    data,
    async get(key) { return { [key]: this.data[key] }; },
    async set(values) { Object.assign(this.data, structuredClone(values)); },
    async remove(key) { delete this.data[key]; }
  };
}

class MemoryKeyRepository {
  key = null;
  async getOrCreateWrappingKey() {
    this.key ??= await cryptoProvider.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return this.key;
  }
}

test('Install Code uses 128 bits of secure random data and includes a typo-detection checksum', () => {
  const first = generateInstallCode(cryptoProvider);
  const second = generateInstallCode(cryptoProvider);
  assert.match(first, /^LC-[0-9A-HJKMNP-TV-Z]{26}-[0-9A-F]{4}$/);
  assert.equal(parseInstallCode(first).length, 16);
  assert.notEqual(first, second);
  assert.equal(parseInstallCode(first.toLowerCase()).length, 16);
  const changedChecksumDigit = first.endsWith('0') ? '1' : '0';
  assert.throws(() => parseInstallCode(`${first.slice(0, -1)}${changedChecksumDigit}`), /checksum/);
  assert.throws(() => parseInstallCode('LC-INVALID'), /length/);
});

test('encrypted backup round-trip restores the original profile only with the matching Install Code', async () => {
  const code = generateInstallCode(cryptoProvider);
  const profile = {
    format: 'localcache-next-backup',
    formatVersion: 1,
    exportedAt: '2026-12-23T00:00:00.000Z',
    app: { name: 'LocalCache Next', version: '0.6.0' },
    data: { state: { schemaVersion: 3, protectedSites: ['example.com'] }, filterSources: { schemaVersion: 4, sources: [] } }
  };
  const encrypted = await createEncryptedBackupEnvelope(profile, code, { cryptoProvider });
  assert.equal(encrypted.format, ENCRYPTED_BACKUP_FORMAT);
  assert.equal(encrypted.cipher, 'AES-256-GCM');
  assert.equal(encrypted.kdf, 'HKDF-SHA-256');
  assert.equal(JSON.stringify(encrypted).includes('example.com'), false);
  assert.deepEqual(await decryptEncryptedBackupEnvelope(encrypted, code, { cryptoProvider }), profile);
  await assert.rejects(() => decryptEncryptedBackupEnvelope(encrypted, generateInstallCode(cryptoProvider), { cryptoProvider }), /incorrect|changed|damaged/);
});

test('encrypted backup rejects ciphertext and authenticated-header tampering', async () => {
  const code = generateInstallCode(cryptoProvider);
  const profile = { format: 'localcache-next-backup', data: { privateSite: 'private.example' } };
  const encrypted = await createEncryptedBackupEnvelope(profile, code, { cryptoProvider });

  const changedCiphertext = structuredClone(encrypted);
  changedCiphertext.ciphertext = `${changedCiphertext.ciphertext.startsWith('A') ? 'B' : 'A'}${changedCiphertext.ciphertext.slice(1)}`;
  await assert.rejects(() => decryptEncryptedBackupEnvelope(changedCiphertext, code, { cryptoProvider }));

  const changedHeader = structuredClone(encrypted);
  changedHeader.exportedAt = '2026-01-01T00:00:00.000Z';
  await assert.rejects(() => decryptEncryptedBackupEnvelope(changedHeader, code, { cryptoProvider }));
});

test('install identity persists only a wrapped code and can reveal it after a store instance is recreated', async () => {
  const storage = mockStorage();
  const repository = new MemoryKeyRepository();
  const firstStore = new InstallIdentityStore({ storageArea: storage, keyRepository: repository, cryptoProvider });
  const code = await firstStore.getOrCreate();
  const stored = storage.data[INSTALL_IDENTITY_STORAGE_KEY];

  assert.equal(typeof code, 'string');
  assert.equal(stored.algorithm, 'AES-256-GCM');
  assert.equal(JSON.stringify(stored).includes(code), false);
  assert.equal(JSON.stringify(stored).includes(code.replace(/-/g, '')), false);

  const reopenedStore = new InstallIdentityStore({ storageArea: storage, keyRepository: repository, cryptoProvider });
  assert.equal(await reopenedStore.get(), code);
});

test('install identity replacement validates checksum before changing stored identity', async () => {
  const storage = mockStorage();
  const repository = new MemoryKeyRepository();
  const identity = new InstallIdentityStore({ storageArea: storage, keyRepository: repository, cryptoProvider });
  const original = await identity.getOrCreate();
  const replacement = generateInstallCode(cryptoProvider);
  await identity.set(replacement);
  assert.equal(await identity.get(), replacement);
  const invalidChecksumDigit = original.endsWith('0') ? '1' : '0';
  await assert.rejects(() => identity.set(`${original.slice(0, -1)}${invalidChecksumDigit}`), /checksum/);
  assert.equal(await identity.get(), replacement);
});


test('install identity can clear a newly staged identity when a cross-device restore fails', async () => {
  const storage = mockStorage();
  const repository = new MemoryKeyRepository();
  const identity = new InstallIdentityStore({ storageArea: storage, keyRepository: repository, cryptoProvider });
  assert.equal(await identity.get(), null);
  await identity.set(generateInstallCode(cryptoProvider));
  assert.ok(storage.data[INSTALL_IDENTITY_STORAGE_KEY]);
  await identity.clear();
  assert.equal(await identity.get(), null);
});

test('encrypted profile backups hide learning hostnames and restore the portable learning summary', async () => {
  const code = generateInstallCode(cryptoProvider);
  const profile = {
    format: 'localcache-next-backup',
    formatVersion: 1,
    exportedAt: '2026-12-23T00:00:00.000Z',
    app: { name: 'LocalCache Next', version: '0.8.0' },
    data: {
      state: { schemaVersion: 3, protectedSites: [] },
      filterSources: { schemaVersion: 4, sources: [] },
      learning: {
        schemaVersion: 1,
        enabled: true,
        lastMaintenanceDay: '2026-12-23',
        updatedAt: '2026-12-23T00:00:00.000Z',
        sites: [{ hostname: 'learning-private.example', enabled: true, dailyVisits: [{ day: '2026-12-23', count: 7 }] }]
      }
    }
  };
  const encrypted = await createEncryptedBackupEnvelope(profile, code, { cryptoProvider });
  assert.equal(JSON.stringify(encrypted).includes('learning-private.example'), false);
  assert.equal(JSON.stringify(encrypted).includes('dailyVisits'), false);
  const restored = await decryptEncryptedBackupEnvelope(encrypted, code, { cryptoProvider });
  assert.deepEqual(restored.data.learning, profile.data.learning);
});
