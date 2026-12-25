import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBackgroundManifest } from '../src/platform/manifest-background.js';

const worker = 'src/background/service-worker.js';

test('Chromium MV3 uses only the service_worker declaration', () => {
  assert.deepEqual(makeBackgroundManifest('chromium', worker), {
    service_worker: worker,
    type: 'module'
  });
});

test('Firefox MV3 uses scripts/event-page declaration without service_worker', () => {
  for (const family of ['firefox', 'firefox-android']) {
    const background = makeBackgroundManifest(family, worker);
    assert.deepEqual(background, { scripts: [worker], type: 'module' });
    assert.equal('service_worker' in background, false);
  }
});

test('Safari MV3 supports both declarations and explicitly prefers service_worker', () => {
  assert.deepEqual(makeBackgroundManifest('safari', worker), {
    scripts: [worker],
    service_worker: worker,
    preferred_environment: ['service_worker'],
    type: 'module'
  });
});

test('unknown browser family and empty worker path are rejected', () => {
  assert.throws(() => makeBackgroundManifest('unknown', worker), /No Manifest V3 background strategy/);
  assert.throws(() => makeBackgroundManifest('chromium', ''), /worker path is required/);
});
