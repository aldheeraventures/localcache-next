import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));

test('store manifest is a focused Chrome MV3 ad blocker with no optional feature bundle', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'LocalCache Ad Blocker');
  assert.deepEqual(new Set(manifest.permissions), new Set([
    'storage', 'declarativeNetRequest'
  ]));
  assert.deepEqual(manifest.host_permissions, ['http://*/*', 'https://*/*']);
  assert.equal(manifest.optional_permissions, undefined);
  assert.equal(manifest.optional_host_permissions, undefined);
  assert.equal(manifest.background.service_worker, 'src/adblocker/background.js');
  assert.equal(manifest.options_ui.page, 'src/adblocker/ui/dashboard.html');
  assert.deepEqual(manifest.declarative_net_request.rule_resources.map((item) => item.id), [
    'easylist_network', 'easyprivacy_network'
  ]);
  assert.deepEqual(manifest.content_scripts[0].js, [
    'filters/cosmetic-filters.js',
    'src/adblocker/content/cosmetic.js'
  ]);
});

test('runtime contains only adblock settings and exact legacy DNR cleanup ranges', async () => {
  const background = await readFile(new URL('../src/adblocker/background.js', import.meta.url), 'utf8');
  assert.match(background, /localcache\.adblock\.settings\.v2/);
  assert.match(background, /1_000_000, 1_099_999/);
  assert.match(background, /1_300_000, 1_309_999/);
  assert.match(background, /2_000_001, 2_004_000/);
  assert.doesNotMatch(background, /fetch\s*\(/);
  assert.doesNotMatch(background, /downloads|learning|website.?health|cache|repair/i);
});

test('cosmetic content script never downloads filters or exposes a data endpoint', async () => {
  const content = await readFile(new URL('../src/adblocker/content/cosmetic.js', import.meta.url), 'utf8');
  assert.match(content, /__LOCALCACHE_COSMETIC_FILTERS__/);
  assert.match(content, /chrome\.storage\.onChanged/);
  assert.doesNotMatch(content, /fetch\s*\(/);
  assert.doesNotMatch(content, /https?:\/\//);
});
