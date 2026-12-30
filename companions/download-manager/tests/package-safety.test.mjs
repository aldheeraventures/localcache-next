import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const extension = path.join(root, 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
const page = fs.readFileSync(path.join(extension, 'manager.html'), 'utf8');
const script = fs.readFileSync(path.join(extension, 'manager.js'), 'utf8');
const model = fs.readFileSync(path.join(extension, 'download-model.js'), 'utf8');

 test('companion manifest stays single-purpose and least-privilege', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['downloads']);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.optional_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.declarative_net_request, undefined);
  assert.equal(manifest.background.service_worker, 'worker.js');
});

test('manager exposes accessible search, status filters and history controls', () => {
  for (const marker of ['id="search"', 'role="status"', 'data-filter="active"', 'data-filter="complete"', 'data-filter="interrupted"', 'id="clear-completed"']) {
    assert.ok(page.includes(marker), `missing UI element ${marker}`);
  }
});

test('UI uses local browser data and does not persist or transmit it', () => {
  assert.match(script, /chrome\.downloads\.search|invokeDownloadsMethod\(chrome\.downloads/);
  assert.equal(/fetch\s*\(|XMLHttpRequest|sendBeacon|chrome\.storage|localStorage|indexedDB/.test(script + model), false);
  assert.equal(/chrome\.downloads\.(open|removeFile|acceptDanger)\s*\(/.test(script + model), false);
});

test('UI derives display values from the privacy-filtered summary, not raw URL/path fields', () => {
  assert.match(script, /summarizeDownloadItem/);
  assert.doesNotMatch(script, /item\.url|item\.finalUrl|item\.referrer|item\.filename\.split/);
});
