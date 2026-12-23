import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultState, STATE_SCHEMA_VERSION } from '../src/shared/constants.js';
import { FILTER_SOURCE_SCHEMA_VERSION } from '../src/protection/filter-source-store.js';
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  createBackupEnvelope,
  prepareFilterSourcesForRestore,
  validateBackupEnvelope
} from '../src/core/backup.js';

function validBackup() {
  return createBackupEnvelope({
    state: createDefaultState(),
    filterSources: { schemaVersion: FILTER_SOURCE_SCHEMA_VERSION, sources: [] }
  }, '2026-12-22T00:00:00.000Z');
}

test('exports and validates a LocalCache profile backup', () => {
  const backup = validBackup();
  const restored = validateBackupEnvelope(backup);
  assert.equal(backup.format, BACKUP_FORMAT);
  assert.equal(backup.formatVersion, BACKUP_FORMAT_VERSION);
  assert.equal(restored.state.schemaVersion, STATE_SCHEMA_VERSION);
  assert.deepEqual(restored.filterSources.sources, []);
});


test('v0.10 learning backups without auto-enroll preference remain compatible and default it off', () => {
  const backup = validBackup();
  delete backup.data.learning.autoEnroll;
  const restored = validateBackupEnvelope(backup);
  assert.equal(restored.learning.autoEnroll, false);
});

test('new backups preserve the explicit auto-enroll preference', () => {
  const backup = validBackup();
  backup.data.learning.autoEnroll = true;
  const restored = validateBackupEnvelope(backup);
  assert.equal(restored.learning.autoEnroll, true);
});

test('rejects a file that is not a LocalCache backup', () => {
  const backup = validBackup();
  backup.format = 'other-format';
  assert.throws(() => validateBackupEnvelope(backup), /not a LocalCache profile backup/i);
});

test('rejects a future backup format version', () => {
  const backup = validBackup();
  backup.formatVersion += 1;
  assert.throws(() => validateBackupEnvelope(backup), /Unsupported LocalCache backup format version/i);
});

test('rejects newer settings schemas without changing existing data', () => {
  const backup = validBackup();
  backup.data.state.schemaVersion += 1;
  assert.throws(() => validateBackupEnvelope(backup), /Settings schema .* is not supported/i);
});

test('rejects malformed or modified preference data instead of silently dropping it', () => {
  const backup = validBackup();
  backup.data.state.protectedSites = ['not a valid hostname/path'];
  assert.throws(() => validateBackupEnvelope(backup), /invalid or unsupported settings/i);
});

test('rejects unsupported filter-source schema versions', () => {
  const backup = validBackup();
  backup.data.filterSources.schemaVersion += 1;
  assert.throws(() => validateBackupEnvelope(backup), /Filter-source schema .* is not supported/i);
});

test('rejects backups with invalid filter-source payloads', () => {
  const backup = validBackup();
  backup.data.filterSources.sources = [{ id: 'bad', slot: 0 }];
  assert.throws(() => validateBackupEnvelope(backup), /invalid or unsupported filter-source data/i);
});

test('rejects oversized backup payloads', () => {
  const backup = validBackup();
  backup.extra = 'x'.repeat(8 * 1024 * 1024);
  assert.throws(() => validateBackupEnvelope(backup), /exceeds the 8 MB import limit/i);
});

test('preserves supported LocalCache preferences, protected sites, site overrides and activity', () => {
  const state = createDefaultState();
  state.globalEnabled = false;
  state.preferences.protectionScope = 'all-sites';
  state.preferences.adAndTrackerProtection = true;
  state.protectedSites = ['example.org', 'shop.example.com'];
  state.siteOverrides = { 'paused.example.net': false };
  state.activity = [{ id: 'event-1', timestamp: 1_797_000_000_000, kind: 'notice', message: 'Test activity', hostname: 'example.org' }];
  const backup = createBackupEnvelope({ state, filterSources: { schemaVersion: FILTER_SOURCE_SCHEMA_VERSION, sources: [] } });
  const restored = validateBackupEnvelope(backup);
  assert.equal(restored.state.globalEnabled, false);
  assert.equal(restored.state.preferences.protectionScope, 'all-sites');
  assert.deepEqual(restored.state.protectedSites, ['example.org', 'shop.example.com']);
  assert.deepEqual(restored.state.siteOverrides, { 'paused.example.net': false });
  assert.equal(restored.state.activity[0].message, 'Test activity');
});


test('pauses imported automatic schedules without changing source rules or review state', () => {
  const source = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    enabled: true,
    autoUpdate: true,
    nextUpdateAt: '2026-12-23T00:00:00.000Z',
    reviewStatus: 'reviewed-by-user',
    name: 'Test list',
    rules: [{ id: 2000000 }]
  };
  const manualSource = { ...source, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', autoUpdate: false, nextUpdateAt: null };
  const restored = prepareFilterSourcesForRestore({ schemaVersion: FILTER_SOURCE_SCHEMA_VERSION, sources: [source, manualSource] });
  assert.equal(restored.sources[0].enabled, true);
  assert.equal(restored.sources[0].reviewStatus, 'reviewed-by-user');
  assert.equal(restored.sources[0].autoUpdate, false);
  assert.equal(restored.sources[0].nextUpdateAt, null);
  assert.match(restored.sources[0].lastError, /paused during restore/i);
  assert.deepEqual(restored.sources[0].rules, source.rules);
  assert.equal(restored.sources[1].autoUpdate, false);
  assert.deepEqual(source.autoUpdate, true, 'the exported source object is not mutated');
});


test('exports and validates bounded learning summaries inside the encrypted profile payload', () => {
  const learning = {
    schemaVersion: 1, enabled: true, lastMaintenanceDay: '2026-12-23', updatedAt: '2026-12-23T00:00:00.000Z',
    sites: [{ hostname: 'example.com', enabled: true, dailyVisits: [{ day: '2026-12-23', count: 4 }] }]
  };
  const backup = createBackupEnvelope({
    state: createDefaultState(),
    filterSources: { schemaVersion: FILTER_SOURCE_SCHEMA_VERSION, sources: [] },
    learning
  });
  const restored = validateBackupEnvelope(backup);
  assert.equal(restored.learning.schemaVersion, 2);
  assert.equal(restored.learning.sites[0].hostname, 'example.com');
  assert.deepEqual(restored.learning.sites[0].dailyVisits, [{ day: '2026-12-23', count: 4 }]);
  assert.deepEqual(restored.learning.sites[0].adSignals, []);
});

test('v0.8 backups preserve encrypted-profile ad and window evidence after validation', () => {
  const learning = {
    schemaVersion: 2, enabled: true, lastMaintenanceDay: '2026-12-23', updatedAt: '2026-12-23T00:00:00.000Z',
    sites: [{ hostname: 'example.com', enabled: true, dailyVisits: [],
      adSignals: [{ kind: 'ad-marked-frame', dailyObservations: [{ day: '2026-12-23', count: 3 }], feedback: 'confirmed-ad' }],
      windowSignals: [{ kind: 'multiple-targets-one-click', dailyObservations: [{ day: '2026-12-23', count: 2 }], maxTargets: 3, feedback: 'unwanted' }] }]
  };
  const backup = createBackupEnvelope({ state: createDefaultState(), filterSources: { schemaVersion: FILTER_SOURCE_SCHEMA_VERSION, sources: [] }, learning });
  const restored = validateBackupEnvelope(backup);
  assert.equal(restored.learning.autoEnroll, false, 'older backups must keep auto-enrollment off by default');
  const { autoEnroll, ...restoredLegacyLearning } = restored.learning;
  assert.deepEqual(restoredLegacyLearning, learning);
});

test('v0.6 and v0.5.1 backups without learning data migrate to an empty disabled learning profile', () => {
  const backup = validBackup();
  delete backup.data.learning;
  const restored = validateBackupEnvelope(backup);
  assert.equal(restored.learning.enabled, false);
  assert.deepEqual(restored.learning.sites, []);
});

test('rejects malformed learning data in a profile backup', () => {
  const backup = validBackup();
  backup.data.learning = { schemaVersion: 1, enabled: true, sites: [{ hostname: 'https://example.com/path', enabled: true, dailyVisits: [] }] };
  assert.throws(() => validateBackupEnvelope(backup), /invalid or unsupported learning data/i);
});

test('older v0.15 profile backups without popup domain arrays import with empty lists', () => {
  const backup = validBackup();
  delete backup.data.state.preferences.popupBlockedDomains;
  delete backup.data.state.preferences.popupAllowedDomains;
  const restored = validateBackupEnvelope(backup);
  assert.deepEqual(restored.state.preferences.popupBlockedDomains, []);
  assert.deepEqual(restored.state.preferences.popupAllowedDomains, []);
});
