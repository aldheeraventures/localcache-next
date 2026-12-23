import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRecommendedLearning, applyRecommendedPreferences } from '../src/core/recommended-setup.js';

test('recommended setup enables supported network categories globally without changing unrelated settings', () => {
  const previous = {
    globalEnabled: false, siteOverrides: { 'example.org': false }, protectedSites: ['example.com'], activity: [{ message: 'keep' }],
    preferences: { protectionScope: 'selected-sites', adAndTrackerProtection: false, cryptominerProtection: false, smartCache: false, optimizationMode: 'compatibility', popupProtectionMode: 'observe' }
  };
  const next = applyRecommendedPreferences(previous);
  assert.equal(next.globalEnabled, true);
  assert.equal(next.preferences.protectionScope, 'all-sites');
  assert.equal(next.preferences.adAndTrackerProtection, true);
  assert.equal(next.preferences.cryptominerProtection, true);
  assert.equal(next.preferences.smartCache, false);
  assert.equal(next.preferences.optimizationMode, 'compatibility');
  assert.equal(next.preferences.popupProtectionMode, 'observe');
  assert.deepEqual(next.siteOverrides, previous.siteOverrides);
  assert.deepEqual(next.protectedSites, previous.protectedSites);
  assert.deepEqual(next.activity, previous.activity);
});

test('recommended learning setup enables learning and auto-enrollment while preserving evidence and feedback', () => {
  const previous = { schemaVersion: 2, enabled: false, autoEnroll: false, sites: [{ hostname: 'example.com', enabled: true, dailyVisits: [{ day: '2026-12-23', count: 4 }], adSignals: [{ kind: 'ad-marked-frame', dailyObservations: [{ day: '2026-12-23', count: 1 }], feedback: 'not-ad' }], windowSignals: [] }], lastMaintenanceDay: null, updatedAt: '2026-12-22T00:00:00.000Z' };
  const next = applyRecommendedLearning(previous);
  assert.equal(next.enabled, true);
  assert.equal(next.autoEnroll, true);
  assert.deepEqual(next.sites, previous.sites);
  assert.equal(next.sites[0].adSignals[0].feedback, 'not-ad');
});
