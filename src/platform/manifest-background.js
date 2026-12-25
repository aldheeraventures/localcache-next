/**
 * Return the Manifest V3 background declaration for a specific browser family.
 * Chromium requires service_worker only; Firefox uses scripts/event pages;
 * Safari supports both and prefers a service worker when available.
 */
export function makeBackgroundManifest(family, workerPath) {
  if (typeof workerPath !== 'string' || workerPath.length === 0) {
    throw new TypeError('A background worker path is required.');
  }

  if (family === 'chromium') {
    return { service_worker: workerPath, type: 'module' };
  }

  if (family === 'firefox' || family === 'firefox-android') {
    return { scripts: [workerPath], type: 'module' };
  }

  if (family === 'safari') {
    return {
      scripts: [workerPath],
      service_worker: workerPath,
      preferred_environment: ['service_worker'],
      type: 'module'
    };
  }

  throw new Error(`No Manifest V3 background strategy for ${family}`);
}
