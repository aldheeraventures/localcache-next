import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS } from '../src/shared/constants.js';
import { validateMessage } from '../src/shared/message-schema.js';

test('accepts state query commands', () => {
  assert.deepEqual(validateMessage({ type: COMMANDS.GET_STATE }), { ok: true });
});

test('rejects non-boolean global preference', () => {
  assert.equal(validateMessage({ type: COMMANDS.SET_GLOBAL_ENABLED, enabled: 'yes' }).ok, false);
});

test('validates click intent shape', () => {
  assert.equal(validateMessage({
    type: COMMANDS.RECORD_CLICK_INTENT,
    intent: { id: 'abc', destination: 'https://example.com' }
  }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.RECORD_CLICK_INTENT, intent: {} }).ok, false);
});

test('rejects unknown commands', () => {
  assert.equal(validateMessage({ type: 'unknown:command' }).ok, false);
});

test('site preference accepts hostnames but rejects origin/path strings', () => {
  assert.equal(validateMessage({ type: COMMANDS.SET_SITE_ENABLED, hostname: 'example.com', enabled: false }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SET_SITE_ENABLED, hostname: 'https://example.com/path', enabled: false }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.SET_SITE_ENABLED, hostname: '*.example.com', enabled: false }).ok, false);
});


test('click intent payload is strict and destination length is bounded', () => {
  assert.equal(validateMessage({ type: COMMANDS.RECORD_CLICK_INTENT, intent: { id: 'x', destination: 'https://example.com', timestamp: 123 } }).ok, false, 'page-originated timestamps are not accepted');
  assert.equal(validateMessage({ type: COMMANDS.RECORD_CLICK_INTENT, intent: { id: 'x', destination: 'https://example.com', extra: 10 } }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.RECORD_CLICK_INTENT, intent: { id: 'x', destination: 'x'.repeat(9000) } }).ok, false);
});

test('accepts the explicit site-access synchronization command', () => {
  assert.deepEqual(validateMessage({ type: COMMANDS.SYNC_SITE_ACCESS }), { ok: true });
});


test('GET_STATE accepts only a safe non-negative source tab id', () => {
  assert.equal(validateMessage({ type: COMMANDS.GET_STATE, sourceTabId: 42 }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.GET_STATE, sourceTabId: -1 }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.GET_STATE, sourceTabId: 1.5 }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.GET_STATE, sourceTabId: '42' }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.GET_STATE, extra: true }).ok, false);
});


test('legacy per-category activation commands are no longer part of the message protocol', () => {
  assert.equal(validateMessage({ type: 'protection:set-category', category: 'adsAndTrackers', enabled: true }).ok, false);
  assert.equal(validateMessage({ type: 'protection:set-category', category: 'cryptominers', enabled: false }).ok, false);
});

test('validates filter-source commands with bounded fields', () => {
  assert.equal(validateMessage({ type: COMMANDS.FILTER_GET_SOURCES }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_ADD_SOURCE, url: 'https://filters.example.org/list.txt' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_ADD_SOURCE, url: 'x'.repeat(2049) }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_ADD_SOURCE, url: 'https://filters.example.org/list.txt', extra: true }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_UPDATE_SOURCE, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_SET_SOURCE_ENABLED, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', enabled: false }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_REMOVE_SOURCE, id: '../bad' }).ok, false);
});

test('matched-rule diagnostics command requires a safe source tab ID', () => {
  assert.equal(validateMessage({ type: COMMANDS.PROTECTION_GET_MATCHED_RULES, sourceTabId: 42 }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.PROTECTION_GET_MATCHED_RULES, sourceTabId: -1 }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.PROTECTION_GET_MATCHED_RULES, sourceTabId: '42' }).ok, false);
});


test('validates publisher/license metadata and review commands', () => {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const details = { publisher: 'Maintainer', publisherUrl: 'https://publisher.example.org', license: 'CC0', licenseUrl: 'https://publisher.example.org/license' };
  assert.equal(validateMessage({ type: COMMANDS.FILTER_ADD_SOURCE, url: 'https://filters.example.org/list.txt', details }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_ADD_SOURCE, url: 'https://filters.example.org/list.txt', details: { publisher: 'x'.repeat(121) } }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_UPDATE_SOURCE_DETAILS, id, details }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_SET_SOURCE_REVIEWED, id, reviewed: true }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_SET_SOURCE_REVIEWED, id, reviewed: 'yes' }).ok, false);
});


test('validates selected/all-sites protection scope and protected website commands', () => {
  assert.equal(validateMessage({ type: COMMANDS.SET_PROTECTION_SCOPE, scope: 'selected-sites' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SET_PROTECTION_SCOPE, scope: 'all-sites' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SET_PROTECTION_SCOPE, scope: 'anywhere' }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.SET_PROTECTED_SITE, sourceTabId: 42 }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SET_PROTECTED_SITE, sourceTabId: -2 }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.REMOVE_PROTECTED_SITE, hostname: 'example.com' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.REMOVE_PROTECTED_SITE, hostname: 'https://example.com' }).ok, false);
});

test('validates scheduled filter-source updates and supported intervals', () => {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  assert.equal(validateMessage({ type: COMMANDS.FILTER_SET_SOURCE_SCHEDULE, id, autoUpdate: true, intervalDays: 7 }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_SET_SOURCE_SCHEDULE, id, autoUpdate: false, intervalDays: 30 }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_SET_SOURCE_SCHEDULE, id, autoUpdate: true, intervalDays: 2 }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.FILTER_SET_SOURCE_SCHEDULE, id, autoUpdate: 'yes', intervalDays: 7 }).ok, false);
});

test('validates profile backup export and import command boundaries', () => {
  assert.deepEqual(validateMessage({ type: COMMANDS.BACKUP_EXPORT }), { ok: true });
  assert.equal(validateMessage({ type: COMMANDS.BACKUP_EXPORT, extra: true }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.BACKUP_IMPORT, backup: { format: 'localcache-next-backup' } }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.BACKUP_IMPORT, backup: { format: 'localcache-next-backup' }, extra: true }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.BACKUP_IMPORT, backup: 'not-an-object' }).ok, false);
});

test('rejects oversized profile backup import messages before routing', () => {
  const backup = { format: 'localcache-next-backup', payload: 'x'.repeat(12 * 1024 * 1024 + 1) };
  assert.equal(validateMessage({ type: COMMANDS.BACKUP_IMPORT, backup }).ok, false);
});

test('install identity retrieval is an extension-only command with no extra payload', () => {
  assert.deepEqual(validateMessage({ type: COMMANDS.INSTALL_IDENTITY_GET }), { ok: true });
  assert.equal(validateMessage({ type: COMMANDS.INSTALL_IDENTITY_GET, installCode: 'x' }).ok, false);
});

test('encrypted backup import accepts an optional bounded Install Code', () => {
  const backup = { format: 'localcache-next-encrypted-backup', formatVersion: 1 };
  assert.equal(validateMessage({ type: COMMANDS.BACKUP_IMPORT, backup }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.BACKUP_IMPORT, backup, installCode: 'LC-ABCD-1234' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.BACKUP_IMPORT, backup, installCode: '' }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.BACKUP_IMPORT, backup, installCode: 'x'.repeat(81) }).ok, false);
});


test('learning commands expose site-specific controls but no redundant global activation switches', () => {
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_GET_STATE }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_CLEAR }).ok, true);
  assert.equal(validateMessage({ type: 'learning:set-enabled', enabled: false }).ok, false);
  assert.equal(validateMessage({ type: 'learning:set-auto-enroll', enabled: false }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_SET_SITE, hostname: 'example.com', enabled: true }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_SET_SITE, hostname: 'shop.example.com/path', enabled: true }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_REMOVE_SITE, hostname: 'example.com' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_REMOVE_SITE, hostname: 'example.com', extra: true }).ok, false);
});


test('validates bounded behaviour-intelligence observer and feedback messages', () => {
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_OBSERVER_STATUS }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_RECORD_AD_HINT, kind: 'ad-marked-frame' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_RECORD_AD_HINT, kind: 'unknown' }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_REPORT_AD, hostname: 'example.com', sourceTabId: 12 }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_REPORT_AD, hostname: 'https://example.com', sourceTabId: 12 }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_SIGNAL_FEEDBACK, hostname: 'example.com', signalType: 'ad', kind: 'ad-marked-frame', feedback: 'confirmed-ad' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_SIGNAL_FEEDBACK, hostname: 'example.com', signalType: 'window', kind: 'multiple-targets-one-click', feedback: 'intentional' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.LEARNING_SIGNAL_FEEDBACK, hostname: 'example.com', signalType: 'window', kind: 'all-domain-popups', feedback: 'close-now' }).ok, false);
});


test('permission activation is not exposed as a background configuration command', () => {
  assert.equal(validateMessage({ type: 'setup:enable-recommended' }).ok, false);
});

test('popup protection mode accepts only off and enforce', () => {
  for (const mode of ['off', 'enforce']) {
    assert.equal(validateMessage({ type: COMMANDS.SET_POPUP_MODE, mode }).ok, true);
  }
  assert.equal(validateMessage({ type: COMMANDS.SET_POPUP_MODE, mode: 'observe' }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.SET_POPUP_MODE, mode: 'block-everything' }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.SET_POPUP_MODE, mode: 'enforce', unexpected: true }).ok, false);
});

test('popup domain rules accept only strict hostnames and known lists', () => {
  assert.equal(validateMessage({ type: COMMANDS.SET_POPUP_DOMAIN_RULE, hostname: 'bad.example', list: 'blocked', enabled: true }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SET_POPUP_DOMAIN_RULE, hostname: 'login.example', list: 'allowed', enabled: true }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SET_POPUP_DOMAIN_RULE, hostname: 'https://bad.example/path', list: 'blocked', enabled: true }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.SET_POPUP_DOMAIN_RULE, hostname: '*.bad.example', list: 'blocked', enabled: true }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.SET_POPUP_DOMAIN_RULE, hostname: 'bad.example', list: 'other', enabled: true }).ok, false);
});

test('download manager messages enforce exact bounded queue payloads', () => {
  const id = '6a112233-4455-6677-8899-aabbccddeeff';
  const sha256 = 'a'.repeat(64);
  assert.equal(validateMessage({ type: COMMANDS.DOWNLOAD_QUEUE_GET }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.DOWNLOAD_QUEUE_ADD, url: 'https://cdn.example.test/file.zip', allowDuplicate: false }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.DOWNLOAD_QUEUE_ADD, url: 'https://cdn.example.test/file.zip', unknown: true }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.DOWNLOAD_QUEUE_REFRESH_URL, id, url: 'https://cdn.example.test/new.zip?token=two' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.DOWNLOAD_QUEUE_REFRESH_URL, id, url: 'https://cdn.example.test/new.zip', extra: true }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.DOWNLOAD_QUEUE_PAUSE, id }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.DOWNLOAD_QUEUE_SAVED, id, sha256 }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.DOWNLOAD_QUEUE_SAVED, id, sha256: 'not-a-digest' }).ok, false);
  assert.equal(validateMessage({ type: 'download:interception-set', enabled: true }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.DOWNLOAD_RECORD_CLICK, url: 'https://cdn.example.test/file.zip', elementKey: id, timestamp: Date.now() }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.DOWNLOAD_RECORD_CLICK, url: 'https://cdn.example.test/file.zip', elementKey: id }).ok, false, 'the event timestamp is required for exact request adjacency');
  assert.equal(validateMessage({ type: COMMANDS.DOWNLOAD_RECORD_CLICK, url: 'https://cdn.example.test/file.zip', elementKey: id, timestamp: Date.now(), tabId: 3 }).ok, false);
});

test('site-insights observer accepts bounded coarse metrics and rejects raw or unknown fields', () => {
  const snapshot = {
    metrics: { ttfbMs: 120, fcpMs: 600, lcpMs: 900, inpMs: 80, cls: 0.02, domContentLoadedMs: 700, loadMs: 900 },
    counts: { resources: 44, scriptResources: 12, stylesheetResources: 3, imageResources: 10, fontResources: 1, fetchResources: 8, otherResources: 10, transferBytes: 120000, failedResources: 1, scriptErrors: 0, unhandledRejections: 0, longTasks: 2, longTaskDurationMs: 80 },
    technologies: ['react', 'nextjs']
  };
  assert.equal(validateMessage({ type: COMMANDS.SITE_INSIGHTS_RECORD, snapshot }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SITE_INSIGHTS_GET }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SITE_INSIGHTS_CLEAR }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SITE_INSIGHTS_RECORD, snapshot: { ...snapshot, url: 'https://example.test/?token=secret' } }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.SITE_INSIGHTS_RECORD, snapshot: { ...snapshot, metrics: { ...snapshot.metrics, lcpMs: -1 } } }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.SITE_INSIGHTS_RECORD, snapshot: { ...snapshot, technologies: ['example-plugin'] } }).ok, false);
});

test('custom CSS commands require an exact eligible-site context and bounded payload', () => {
  const context = { sourceTabId: 12, hostname: 'example.com' };
  assert.equal(validateMessage({ type: COMMANDS.SITE_CSS_GET, ...context }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SITE_CSS_CLEAR, ...context }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SITE_CSS_PREVIEW, ...context, css: 'body { color: red; }' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SITE_CSS_SAVE, ...context, css: '' }).ok, true);
  assert.equal(validateMessage({ type: COMMANDS.SITE_CSS_SAVE, ...context, css: 'x'.repeat(12_001) }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.SITE_CSS_PREVIEW, sourceTabId: 12, hostname: 'https://example.com', css: 'body { color: red; }' }).ok, false);
  assert.equal(validateMessage({ type: COMMANDS.SITE_CSS_CLEAR, ...context, extra: true }).ok, false);
});
