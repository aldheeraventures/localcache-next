export const SITE_HOST_PATTERNS = Object.freeze(['http://*/*', 'https://*/*']);
export const OPTIONAL_SITE_PERMISSIONS = Object.freeze(['webNavigation']);
export const CLICK_OBSERVER_SCRIPT_ID = 'localcache-next-click-observer';
export const DOWNLOAD_CLICK_OBSERVER_SCRIPT_ID = 'localcache-next-download-click-observer';

export const DOWNLOAD_CLICK_OBSERVER_DEFINITION = Object.freeze({
  id: DOWNLOAD_CLICK_OBSERVER_SCRIPT_ID,
  matches: SITE_HOST_PATTERNS,
  js: ['src/content/download-click-observer.js'],
  runAt: 'document_start',
  allFrames: false,
  persistAcrossSessions: true
});

export const CLICK_OBSERVER_DEFINITION = Object.freeze({
  id: CLICK_OBSERVER_SCRIPT_ID,
  matches: SITE_HOST_PATTERNS,
  js: ['src/content/click-observer.js'],
  runAt: 'document_start',
  allFrames: true,
  persistAcrossSessions: true
});

let synchronizationQueue = Promise.resolve();
let downloadSynchronizationQueue = Promise.resolve();

/**
 * Keep the observer registration aligned with explicit user grants. The
 * observer requires both host access and webNavigation so that click intents
 * can be correlated with the browser-reported opener frame.
 */
export function syncClickObserverRegistration(apis) {
  const operation = synchronizationQueue.then(() => applyClickObserverRegistration(apis), () => applyClickObserverRegistration(apis));
  synchronizationQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

async function applyClickObserverRegistration({ permissions, scripting }) {
  if (!permissions?.contains || !scripting?.getRegisteredContentScripts
    || !scripting?.registerContentScripts || !scripting?.unregisterContentScripts) {
    throw new Error('Dynamic content-script registration is unavailable.');
  }

  const [hasHostAccess, hasNavigationAccess] = await Promise.all([
    permissions.contains({ origins: [...SITE_HOST_PATTERNS] }),
    permissions.contains({ permissions: [...OPTIONAL_SITE_PERMISSIONS] })
  ]);
  const shouldRegister = Boolean(hasHostAccess && hasNavigationAccess);
  const registered = await scripting.getRegisteredContentScripts({ ids: [CLICK_OBSERVER_SCRIPT_ID] });
  const isRegistered = Array.isArray(registered) && registered.some((entry) => entry.id === CLICK_OBSERVER_SCRIPT_ID);

  if (shouldRegister && !isRegistered) {
    await scripting.registerContentScripts([{
      ...CLICK_OBSERVER_DEFINITION,
      matches: [...SITE_HOST_PATTERNS],
      js: [...CLICK_OBSERVER_DEFINITION.js]
    }]);
  } else if (!shouldRegister && isRegistered) {
    await scripting.unregisterContentScripts({ ids: [CLICK_OBSERVER_SCRIPT_ID] });
  }

  return {
    hasHostAccess: Boolean(hasHostAccess),
    hasNavigationAccess: Boolean(hasNavigationAccess),
    enabled: shouldRegister,
    registered: shouldRegister
  };
}

/**
 * Register the separate top-frame download click observer. Unlike popup and
 * navigation intelligence, this feature does not need webNavigation access.
 */
export function syncDownloadClickObserverRegistration({ permissions, scripting, enabled = false }) {
  const operation = downloadSynchronizationQueue.then(
    () => applyDownloadClickObserverRegistration({ permissions, scripting, enabled }),
    () => applyDownloadClickObserverRegistration({ permissions, scripting, enabled })
  );
  downloadSynchronizationQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

async function applyDownloadClickObserverRegistration({ permissions, scripting, enabled }) {
  if (!permissions?.contains || !scripting?.getRegisteredContentScripts
    || !scripting?.registerContentScripts || !scripting?.unregisterContentScripts) {
    throw new Error('Dynamic download-observer registration is unavailable.');
  }
  const hasHostAccess = await permissions.contains({ origins: [...SITE_HOST_PATTERNS] });
  const shouldRegister = enabled === true && hasHostAccess;
  const registered = await scripting.getRegisteredContentScripts({ ids: [DOWNLOAD_CLICK_OBSERVER_SCRIPT_ID] });
  const isRegistered = Array.isArray(registered) && registered.some((entry) => entry.id === DOWNLOAD_CLICK_OBSERVER_SCRIPT_ID);
  if (shouldRegister && !isRegistered) {
    await scripting.registerContentScripts([{
      ...DOWNLOAD_CLICK_OBSERVER_DEFINITION,
      matches: [...SITE_HOST_PATTERNS],
      js: [...DOWNLOAD_CLICK_OBSERVER_DEFINITION.js]
    }]);
  } else if (!shouldRegister && isRegistered) {
    await scripting.unregisterContentScripts({ ids: [DOWNLOAD_CLICK_OBSERVER_SCRIPT_ID] });
  }
  return { hasHostAccess: Boolean(hasHostAccess), enabled: shouldRegister, registered: shouldRegister };
}
