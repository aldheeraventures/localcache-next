import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLICK_OBSERVER_SCRIPT_ID,
  CLICK_OBSERVER_DEFINITION,
  DOWNLOAD_CLICK_OBSERVER_SCRIPT_ID,
  DOWNLOAD_CLICK_OBSERVER_DEFINITION,
  syncDownloadClickObserverRegistration,
  SITE_HOST_PATTERNS,
  OPTIONAL_SITE_PERMISSIONS,
  syncClickObserverRegistration
} from '../src/platform/content-script-lifecycle.js';

function fakeApis({ hasHostAccess = false, hasNavigationAccess = false, existing = false } = {}) {
  const calls = [];
  const permissions = {
    async contains(args) {
      calls.push(['contains', args]);
      if ('origins' in args) return hasHostAccess;
      if ('permissions' in args) return hasNavigationAccess;
      return false;
    }
  };
  let registered = existing ? [{ id: CLICK_OBSERVER_SCRIPT_ID }] : [];
  const scripting = {
    async getRegisteredContentScripts(args) {
      calls.push(['getRegisteredContentScripts', args]);
      return registered;
    },
    async registerContentScripts(definitions) {
      calls.push(['registerContentScripts', definitions]);
      registered = definitions;
    },
    async unregisterContentScripts(args) {
      calls.push(['unregisterContentScripts', args]);
      registered = [];
    }
  };
  return { permissions, scripting, calls, registered: () => registered };
}

test('registers the click observer only after host and navigation permissions are granted', async () => {
  const api = fakeApis({ hasHostAccess: true, hasNavigationAccess: true });
  const result = await syncClickObserverRegistration(api);
  assert.deepEqual(result, { hasHostAccess: true, hasNavigationAccess: true, enabled: true, registered: true });
  const registration = api.calls.find(([name]) => name === 'registerContentScripts');
  assert.ok(registration);
  assert.equal(registration[1][0].id, CLICK_OBSERVER_SCRIPT_ID);
  assert.deepEqual(registration[1][0].matches, SITE_HOST_PATTERNS);
  assert.deepEqual(registration[1][0].js, ['src/content/click-observer.js']);
  assert.equal(registration[1][0].runAt, 'document_start');
  assert.equal(registration[1][0].allFrames, true);
  assert.equal(registration[1][0].persistAcrossSessions, true);
  assert.deepEqual(OPTIONAL_SITE_PERMISSIONS, ['webNavigation']);
});

test('does not register when host permission is missing', async () => {
  const api = fakeApis({ hasHostAccess: false, hasNavigationAccess: true });
  const result = await syncClickObserverRegistration(api);
  assert.equal(result.enabled, false);
  assert.equal(api.calls.some(([name]) => name === 'registerContentScripts'), false);
});

test('does not register when webNavigation permission is missing', async () => {
  const api = fakeApis({ hasHostAccess: true, hasNavigationAccess: false });
  const result = await syncClickObserverRegistration(api);
  assert.equal(result.enabled, false);
  assert.equal(api.calls.some(([name]) => name === 'registerContentScripts'), false);
});

test('unregisters the observer when either permission is revoked', async () => {
  const api = fakeApis({ hasHostAccess: true, hasNavigationAccess: false, existing: true });
  const result = await syncClickObserverRegistration(api);
  assert.equal(result.enabled, false);
  assert.ok(api.calls.some(([name, args]) => name === 'unregisterContentScripts'
    && args.ids.includes(CLICK_OBSERVER_SCRIPT_ID)));
  assert.equal(api.registered().length, 0);
});

test('does not duplicate registration when the observer is already registered', async () => {
  const api = fakeApis({ hasHostAccess: true, hasNavigationAccess: true, existing: true });
  const result = await syncClickObserverRegistration(api);
  assert.equal(result.enabled, true);
  assert.equal(api.calls.some(([name]) => name === 'registerContentScripts'), false);
});

test('fails closed when dynamic registration APIs are missing', async () => {
  await assert.rejects(
    syncClickObserverRegistration({ permissions: { contains: async () => true }, scripting: {} }),
    /Dynamic content-script registration is unavailable/
  );
});

test('serializes overlapping permission synchronizations to avoid duplicate script IDs', async () => {
  const api = fakeApis({ hasHostAccess: true, hasNavigationAccess: true });
  await Promise.all([syncClickObserverRegistration(api), syncClickObserverRegistration(api)]);
  assert.equal(api.calls.filter(([name]) => name === 'registerContentScripts').length, 1);
});


test('download observer registers with HTTP/HTTPS host access alone and does not ask for webNavigation', async () => {
  const calls = [];
  let registered = [];
  const apis = {
    permissions: { async contains(args) { calls.push(['contains', args]); return 'origins' in args; } },
    scripting: {
      async getRegisteredContentScripts() { return registered; },
      async registerContentScripts(definitions) { calls.push(['register', definitions]); registered = definitions; },
      async unregisterContentScripts(args) { calls.push(['unregister', args]); registered = []; }
    }
  };
  const result = await syncDownloadClickObserverRegistration({ ...apis, enabled: true });
  assert.deepEqual(result, { hasHostAccess: true, enabled: true, registered: true });
  assert.equal(calls.filter(([name]) => name === 'contains').length, 1);
  assert.ok(calls.filter(([name]) => name === 'contains').every(([, args]) => 'origins' in args));
  const definition = calls.find(([name]) => name === 'register')[1][0];
  assert.equal(definition.id, DOWNLOAD_CLICK_OBSERVER_SCRIPT_ID);
  assert.deepEqual(definition.matches, SITE_HOST_PATTERNS);
  assert.deepEqual(definition.js, ['src/content/download-click-observer.js']);
  assert.equal(definition.allFrames, false);
  assert.equal(definition.persistAcrossSessions, true);
  assert.equal(DOWNLOAD_CLICK_OBSERVER_DEFINITION.allFrames, false);
});

test('download observer is not registered without host access and can be explicitly removed', async () => {
  const calls = [];
  let registered = [{ id: DOWNLOAD_CLICK_OBSERVER_SCRIPT_ID }];
  const apis = {
    permissions: { async contains() { return false; } },
    scripting: {
      async getRegisteredContentScripts() { return registered; },
      async registerContentScripts(definitions) { registered = definitions; },
      async unregisterContentScripts(args) { calls.push(args); registered = []; }
    }
  };
  const result = await syncDownloadClickObserverRegistration({ ...apis, enabled: true });
  assert.equal(result.enabled, false);
  assert.equal(registered.length, 0);
  assert.deepEqual(calls[0].ids, [DOWNLOAD_CLICK_OBSERVER_SCRIPT_ID]);
});

test('site-insights observer registers with HTTP/HTTPS host access alone and runs in the top frame at document idle', async () => {
  const {
    SITE_INSIGHTS_OBSERVER_SCRIPT_ID,
    SITE_INSIGHTS_OBSERVER_DEFINITION,
    syncSiteInsightsObserverRegistration
  } = await import('../src/platform/content-script-lifecycle.js');
  const calls = [];
  let registered = [];
  const apis = {
    permissions: {
      async contains(args) { calls.push(['contains', args]); return 'origins' in args; }
    },
    scripting: {
      async getRegisteredContentScripts(args) { calls.push(['get', args]); return registered; },
      async registerContentScripts(definitions) { calls.push(['register', definitions]); registered = definitions; },
      async unregisterContentScripts(args) { calls.push(['unregister', args]); registered = []; }
    }
  };
  const result = await syncSiteInsightsObserverRegistration({ ...apis, enabled: true });
  assert.deepEqual(result, { hasHostAccess: true, enabled: true, registered: true });
  const definition = calls.find(([name]) => name === 'register')[1][0];
  assert.equal(definition.id, SITE_INSIGHTS_OBSERVER_SCRIPT_ID);
  assert.deepEqual(definition.matches, SITE_HOST_PATTERNS);
  assert.deepEqual(definition.js, ['src/content/site-insights-observer.js', 'src/content/site-custom-css-observer.js']);
  assert.equal(definition.runAt, 'document_idle');
  assert.equal(definition.allFrames, false);
  assert.equal(definition.persistAcrossSessions, true);
  assert.equal(SITE_INSIGHTS_OBSERVER_DEFINITION.allFrames, false);
});

test('site-insights observer unregisters when the master switch is off or host access is revoked', async () => {
  const { SITE_INSIGHTS_OBSERVER_SCRIPT_ID, syncSiteInsightsObserverRegistration } = await import('../src/platform/content-script-lifecycle.js');
  let registered = [{ id: SITE_INSIGHTS_OBSERVER_SCRIPT_ID }];
  const calls = [];
  const apis = {
    permissions: { async contains() { return true; } },
    scripting: {
      async getRegisteredContentScripts() { return registered; },
      async registerContentScripts(definitions) { registered = definitions; },
      async unregisterContentScripts(args) { calls.push(args); registered = []; }
    }
  };
  const result = await syncSiteInsightsObserverRegistration({ ...apis, enabled: false });
  assert.equal(result.enabled, false);
  assert.deepEqual(calls[0].ids, [SITE_INSIGHTS_OBSERVER_SCRIPT_ID]);
  assert.equal(registered.length, 0);
});
