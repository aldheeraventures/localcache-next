import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
const packageJson = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('manifest uses MV3 with least-privilege required permissions and dual browser background declaration', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.background.scripts, [manifest.background.service_worker]);
  assert.equal(manifest.background.type, 'module');
  assert.deepEqual(manifest.permissions, ['storage', 'activeTab', 'scripting', 'declarativeNetRequest']);
  assert.equal(manifest.permissions.includes('tabs'), false, 'broad tabs metadata access must not be requested at install time');
  assert.equal(manifest.permissions.includes('activeTab'), true, 'the toolbar popup may inspect only the user-invoked tab');
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined, 'site observers must be registered dynamically after permission grant');
  assert.deepEqual(manifest.optional_permissions, ['downloads', 'webNavigation', 'alarms', 'webRequest']);
  assert.ok(manifest.optional_permissions.includes('downloads'), 'Downloads permission must remain optional');
  assert.equal(manifest.permissions.includes('downloads'), false, 'downloads must not be an install-time permission');
  assert.deepEqual(manifest.optional_host_permissions, ['http://*/*', 'https://*/*']);
});

test('manifest declares DNR while selected-site conditions are runtime-probed', () => {
  assert.ok(manifest.permissions.includes('declarativeNetRequest'));
  assert.equal(manifest.permissions.includes('declarativeNetRequestWithHostAccess'), false);
  assert.equal(manifest.minimum_chrome_version, '121');
});

test('manifest includes opt-in static rulesets for independent protection categories', () => {
  assert.deepEqual(manifest.declarative_net_request.rule_resources.map((entry) => entry.id), ['ruleset_ads_trackers', 'ruleset_cryptominers']);
  assert.ok(manifest.declarative_net_request.rule_resources.every((entry) => entry.enabled === false));
});

test('manifest points only to resources that exist', () => {
  const root = new URL('../', import.meta.url);
  const resources = [
    manifest.background.service_worker,
    ...manifest.background.scripts,
    manifest.action.default_popup,
    manifest.options_ui.page,
    ...Object.values(manifest.icons),
    ...manifest.declarative_net_request.rule_resources.map((entry) => entry.path)
  ];
  for (const resource of resources) {
    assert.equal(fs.existsSync(new URL(resource, root)), true, `${resource} should exist`);
  }
});

test('package and manifest versions stay aligned', () => {
  assert.equal(packageJson.version, manifest.version);
});
