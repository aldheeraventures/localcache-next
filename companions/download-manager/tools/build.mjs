import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionRoot = path.join(packageRoot, 'extension');
const outputRoot = path.join(packageRoot, 'dist', 'LocalCache-Downloads-Chrome');
const manifestPath = path.join(extensionRoot, 'manifest.json');

const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
if (manifest.manifest_version !== 3) throw new Error('Expected a Manifest V3 extension.');
if (JSON.stringify(manifest.permissions) !== JSON.stringify(['downloads'])) {
  throw new Error('The companion must request only the downloads permission.');
}
if (manifest.host_permissions || manifest.optional_permissions || manifest.content_scripts) {
  throw new Error('Unexpected host, optional or content-script permissions in the companion manifest.');
}

const requiredFiles = ['worker.js', 'manager.html', 'manager.js', 'manager.css', 'download-model.js', 'downloads-api.js'];
for (const relative of requiredFiles) {
  await fs.access(path.join(extensionRoot, relative));
}

await fs.rm(outputRoot, { recursive: true, force: true });
await fs.mkdir(path.dirname(outputRoot), { recursive: true });
await fs.cp(extensionRoot, outputRoot, { recursive: true });

const packagedManifest = JSON.parse(await fs.readFile(path.join(outputRoot, 'manifest.json'), 'utf8'));
if (packagedManifest.background.service_worker !== 'worker.js') throw new Error('Packaged service worker path is invalid.');
for (const relative of requiredFiles) await fs.access(path.join(outputRoot, relative));

console.log(`Built unpacked Chrome extension: ${outputRoot}`);
console.log('Manifest permissions: downloads');
console.log('No host permissions, optional permissions, content scripts, remote code or runtime dependencies.');
console.log('Load the output folder through chrome://extensions → Developer mode → Load unpacked.');
