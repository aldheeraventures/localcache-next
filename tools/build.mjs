import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { adaptDnrRuleForTarget } from '../src/platform/network-capabilities.js';
import { makeBackgroundManifest } from '../src/platform/manifest-background.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const baseManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (baseManifest.version !== packageJson.version) throw new Error('package.json and manifest.json versions must match.');
const version = packageJson.version;
if (version !== '1.0.1') throw new Error('This build script is configured for the LocalCache Next 1.0.1 permission-driven activation release.');

const TARGETS = [
  { id: 'Chrome', family: 'chromium', title: 'Chrome MV3', status: 'primary browser-acceptance target' },
  { id: 'Edge', family: 'chromium', title: 'Microsoft Edge MV3', status: 'browser-acceptance target' },
  { id: 'Brave', family: 'chromium', title: 'Brave MV3', status: 'browser-acceptance target' },
  { id: 'Vivaldi', family: 'chromium', title: 'Vivaldi MV3', status: 'browser-acceptance target' },
  { id: 'Firefox-Desktop', family: 'firefox', title: 'Firefox Desktop MV3', status: 'browser-acceptance target' },
  { id: 'Firefox-Android', family: 'firefox-android', title: 'Firefox Android MV3 candidate', status: 'experimental target; verify installability and API coverage' },
  { id: 'Safari-macOS', family: 'safari', title: 'Safari macOS WebExtension input', status: 'Safari WebExtension input; Apple packaging required' },
  { id: 'Safari-iOS', family: 'safari', title: 'Safari iOS WebExtension input', status: 'Safari iOS WebExtension input; containing app required' },
  { id: 'Opera', family: 'opera-mv2', title: 'Opera MV2 webRequest local test package', status: 'local test package; store distribution not asserted' },
  { id: 'Opera-GX', family: 'opera-mv2', title: 'Opera GX MV2 webRequest local test package', status: 'local test package; store distribution not asserted' }
];

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options });
  if (result.error) throw new Error(`Could not start ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    const details = (result.stderr || result.stdout || '').trim();
    throw new Error(`${command} exited with status ${result.status}${details ? `: ${details}` : '.'}`);
  }
  return result;
}

function createArchive(folderPath, archivePath) {
  if (process.platform === 'win32') {
    const script = "$ErrorActionPreference = 'Stop'; Compress-Archive -LiteralPath $env:LC_ZIP_INPUT -DestinationPath $env:LC_ZIP_OUTPUT -Force";
    run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, LC_ZIP_INPUT: folderPath, LC_ZIP_OUTPUT: archivePath }
    });
  } else {
    run('zip', ['-qr', archivePath, path.basename(folderPath)], { cwd: path.dirname(folderPath) });
  }
}

function verifyArchive(archivePath, expectedFolder, requiredFile) {
  if (process.platform === 'win32') {
    const verificationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'localcache-zip-check-'));
    try {
      const script = "$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath $env:LC_ZIP_FILE -DestinationPath $env:LC_ZIP_VERIFY -Force";
      run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        env: { ...process.env, LC_ZIP_FILE: archivePath, LC_ZIP_VERIFY: verificationDir }
      });
      const requiredPath = path.join(verificationDir, expectedFolder, requiredFile);
      if (!fs.existsSync(requiredPath)) throw new Error(`Archive verification failed: ${requiredFile} missing.`);
    } finally { fs.rmSync(verificationDir, { recursive: true, force: true }); }
  } else run('unzip', ['-tq', archivePath]);
}

function copyCommonFiles(packageDir, { includeFullUi = true } = {}) {
  const names = includeFullUi
    ? ['src', 'icons', 'rules', 'README.md', 'CHANGELOG.md', 'docs']
    : ['src/protection/webrequest-rule-matcher.js', 'src/protection/popup-policy.js', 'src/protection/popup-targets.js', 'src/protection/download-manager.js', 'icons', 'rules', 'src/background/opera-network-page.html', 'src/background/opera-mv2-network.js', 'src/ui/opera-protection-popup.html', 'src/ui/opera-protection-popup.js', 'src/ui/downloads.html', 'src/ui/downloads-page.js', 'src/ui/downloads-manager.js', 'src/ui/ui.css', 'docs'];
  for (const name of names) {
    const source = path.join(root, name);
    if (!fs.existsSync(source)) continue;
    const destination = path.join(packageDir, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.cpSync(source, destination, { recursive: true });
  }
}

function transformSafariRules(packageDir) {
  const report = { source: {}, emitted: {}, droppedRuleIds: {} };
  for (const file of ['ads-and-trackers.json', 'cryptominers.json']) {
    const sourcePath = path.join(packageDir, 'rules', file);
    const sourceRules = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
    const accepted = [];
    const dropped = [];
    for (const rule of sourceRules) {
      const adapted = adaptDnrRuleForTarget(rule, 'safari');
      if (adapted) accepted.push(adapted); else dropped.push(rule.id);
    }
    fs.writeFileSync(sourcePath, `${JSON.stringify(accepted, null, 2)}\n`);
    report.source[file] = sourceRules.length;
    report.emitted[file] = accepted.length;
    report.droppedRuleIds[file] = dropped;
  }
  fs.writeFileSync(path.join(packageDir, 'docs', 'SAFARI-RULE-COMPILATION.json'), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

function makeManifest(target) {
  const manifest = structuredClone(baseManifest);
  if (target.family === 'safari') {
    manifest.optional_permissions = manifest.optional_permissions.filter((permission) => !['downloads', 'webRequest'].includes(permission));
  }
  if (target.family === 'chromium') {
    delete manifest.browser_specific_settings;
    manifest.background = makeBackgroundManifest(target.family, baseManifest.background.service_worker);
    return manifest;
  }
  delete manifest.minimum_chrome_version;
  if (target.family === 'firefox') {
    manifest.background = makeBackgroundManifest(target.family, baseManifest.background.service_worker);
    manifest.browser_specific_settings = { gecko: { strict_min_version: '121.0' } };
    return manifest;
  }
  if (target.family === 'firefox-android') {
    manifest.background = makeBackgroundManifest(target.family, baseManifest.background.service_worker);
    // Android DNR/extension API floors are not asserted here; this remains an experimental candidate.
    return manifest;
  }
  if (target.family === 'safari') {
    manifest.background = makeBackgroundManifest(target.family, baseManifest.background.service_worker);
    return manifest;
  }
  throw new Error(`No MV3 manifest strategy for ${target.family}`);
}

function makeOperaManifest() {
  return {
    manifest_version: 2,
    name: 'LocalCache Next — Opera Browser QA',
    short_name: 'LocalCache',
    version,
    description: 'Permission-driven network and user-configured popup protection for Opera desktop. Local browser-acceptance package; network rules use all-websites scope.',
    background: { page: 'src/background/opera-network-page.html', persistent: true },
    browser_action: {
      default_title: 'LocalCache protection',
      default_popup: 'src/ui/opera-protection-popup.html',
      default_icon: { '16': 'icons/icon16.png', '48': 'icons/icon48.png', '128': 'icons/icon128.png' }
    },
    permissions: ['storage'],
    optional_permissions: ['webRequest', 'webRequestBlocking', 'webNavigation', 'downloads', 'alarms', 'http://*/*', 'https://*/*'],
    icons: { '16': 'icons/icon16.png', '48': 'icons/icon48.png', '128': 'icons/icon128.png' }
  };
}

function validateTargetPackage(packageDir, target) {
  const manifestPath = path.join(packageDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (target.family === 'opera-mv2') {
    if (manifest.manifest_version !== 2 || manifest.background?.page !== 'src/background/opera-network-page.html') {
      throw new Error(`${target.id} must be a standalone Opera MV2 background-page package.`);
    }
    if (manifest.declarative_net_request || !manifest.optional_permissions?.includes('webRequestBlocking')
      || !manifest.optional_permissions?.includes('webRequest') || !manifest.optional_permissions?.includes('downloads')
      || !manifest.optional_permissions?.includes('alarms')) {
      throw new Error(`${target.id} must use the separately permissioned Opera webRequest adapter, not DNR.`);
    }
    if (!fs.existsSync(path.join(packageDir, manifest.background.page))) throw new Error(`${target.id} background page is missing.`);
    return;
  }
  if (manifest.manifest_version !== 3 || !manifest.declarative_net_request?.rule_resources?.length) {
    throw new Error(`${target.id} must contain a Manifest V3 DNR package.`);
  }
  if (target.family === 'safari' && (manifest.optional_permissions?.includes('downloads') || manifest.optional_permissions?.includes('webRequest'))) throw new Error('Safari packages must not request unverified Downloads or webRequest APIs.');
  if (target.family !== 'safari' && !manifest.optional_permissions?.includes('downloads')) throw new Error(`${target.id} must declare the optional Downloads API permission.`);
  if (target.family !== 'safari' && !manifest.optional_permissions?.includes('webRequest')) throw new Error(`${target.id} must declare optional webRequest for exact-click download correlation.`);
  if (target.family === 'chromium' && (!manifest.background.service_worker || 'scripts' in manifest.background)) {
    throw new Error(`${target.id} Chromium MV3 package must declare service_worker only; background.scripts is not a Chromium MV3 key.`);
  }
  if ((target.family === 'firefox' || target.family === 'firefox-android')
    && (!manifest.background.scripts?.length || 'service_worker' in manifest.background)) {
    throw new Error(`${target.id} Firefox MV3 package must use scripts only; Firefox does not implement background.service_worker.`);
  }
  if (target.family === 'safari' && (!manifest.background.scripts?.length || !manifest.background.service_worker
    || manifest.background.preferred_environment?.[0] !== 'service_worker')) {
    throw new Error('Safari MV3 package must include both supported background declarations and prefer service_worker.');
  }
  for (const resource of manifest.declarative_net_request.rule_resources) {
    const rules = JSON.parse(fs.readFileSync(path.join(packageDir, resource.path), 'utf8'));
    if (rules.some((rule) => !Number.isInteger(rule.id) || !rule.condition || !rule.action)) {
      throw new Error(`${target.id} has an invalid compiled DNR ruleset: ${resource.path}`);
    }
    if (target.family === 'safari' && rules.some((rule) => ['requestDomains', 'initiatorDomains', 'excludedRequestDomains', 'excludedInitiatorDomains', 'topDomains', 'excludedTopDomains'].some((key) => key in rule.condition))) {
      throw new Error(`Safari ruleset ${resource.path} contains a condition not in Apple's documented stable RuleCondition subset.`);
    }
    if (target.family === 'firefox' || target.family === 'firefox-android') {
      if (rules.some((rule) => 'topDomains' in rule.condition || 'excludedTopDomains' in rule.condition)) {
        throw new Error(`${target.id} must not receive Chrome-specific topDomains conditions.`);
      }
    }
  }
}

function writeTargetPackage(target) {
  const folderName = `LocalCache-Next-${version}-${target.id}`;
  const packageDir = path.join(dist, folderName);
  fs.mkdirSync(packageDir, { recursive: true });
  if (target.family === 'opera-mv2') {
    copyCommonFiles(packageDir);
    fs.writeFileSync(path.join(packageDir, 'manifest.json'), `${JSON.stringify(makeOperaManifest(), null, 2)}\n`);
    fs.writeFileSync(path.join(packageDir, 'TARGET-STATUS.md'), [
      `# ${target.title}`,
      '',
      '**Status:** Local browser-acceptance package; runtime verification is still required.',
      '',
      '- Uses the Opera-documented Manifest V2 `webRequest` / `webRequestBlocking` path. The dashboard requests the declared optional permissions together; eligible services activate automatically after each required grant.',
      '- Network blocking needs webRequest/webRequestBlocking plus HTTP/HTTPS host access; popup blocking additionally needs webNavigation. Network rules intentionally use all-websites scope.',
      '- Packaged ad/tracker and cryptominer categories are active by default once their required permissions are granted.',
      '- Third-party-only rules are intentionally skipped until a public-suffix-aware first-party classifier is integrated; this avoids approximating DNR `domainType` with unsafe hostname inequality.',
      '- Popup protection supports explicit blocked/allowed destination domains in Off/Enforce modes. Unknown destinations are not closed; exact-click duplicate detection is not included in the reduced Opera adapter.',
      '- If webNavigation.onCommitted is exposed, final popup URLs are rechecked after about:blank; otherwise only the initial target URL can be checked.',
      '- Opera says existing MV2 extensions remain usable for now, but new Opera Add-ons store uploads are MV3-only; this package is for local developer testing/sideloading.',
      '- Download engine activates when Downloads, webRequest and alarms permissions plus the required APIs and HTTP/HTTPS access are available. Exact-click adoption remains provenance-gated; the native download is not replaced unless it is confirmed paused, and segmented transfers require strict range/ETag checks. Opera and Opera GX must be tested independently.',
      '- Opera and Opera GX must be tested independently.'
    ].join('\n') + '\n');
  } else {
    copyCommonFiles(packageDir);
    const manifest = makeManifest(target);
    fs.writeFileSync(path.join(packageDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    fs.writeFileSync(path.join(packageDir, 'src/platform/build-target.js'), `// Generated for ${target.title}.\nexport const BUILD_TARGET = '${target.family === 'safari' ? 'safari' : target.family === 'firefox' || target.family === 'firefox-android' ? 'firefox' : 'chromium'}';\n`);
    if (target.family === 'safari') transformSafariRules(packageDir);
    fs.writeFileSync(path.join(packageDir, 'TARGET-STATUS.md'), [
      `# ${target.title}`,
      '',
      `**Package target:** ${target.status}. Static package validation passed; real-browser runtime verification remains outstanding.`,
      '',
      '- Popup enforcement uses optional webNavigation and tabs.remove where exposed. The dashboard reports if final-commit rechecking is unavailable; no universal pre-display blocking is claimed.',
      target.family === 'safari'
        ? '- Safari does not receive the optional Downloads permission because Safari WebExtensions do not expose a verified browser.downloads API; its manager view reports native API unavailability. Use Safari’s built-in downloads UI.\n- Safari DNR rules are precompiled to the documented Safari condition subset. Rules depending on unsupported/unlisted initiator or top-frame domain conditions are omitted. Selected-site network scope is deliberately unavailable; choose All websites to activate the adapted rules. This folder is WebExtension input for an Apple Xcode Safari Web Extension target, not a directly installable Safari app.'
        : target.family === 'firefox-android'
          ? '- Android candidate uses the Firefox event-page background script and DNR. Android Downloads API exposure and installation are feature-detected but unverified; do not infer desktop compatibility. Advanced download interception is experimental until the Android Downloads, webRequest and file-saving APIs are runtime-tested.'
          : target.family === 'firefox'
            ? '- Firefox desktop uses the MV3 background.scripts event-page declaration without the unsupported service_worker key. DNR rules run in all-websites mode only; no Chrome topDomains condition is sent. Save-to-file may use a bounded Blob path if the File System Access API is not available.'
            : '- Download engine v0.18 adds a persistent encrypted LocalCache queue, optional exact-click correlation with redirects, URL refresh and guarded segmented range transfers. Every browser still requires individual live tests. Native browser download is the fallback.\n- LocalCache requests the optional permissions declared by the browser package together during first-run activation. Supported services reconcile automatically from the permissions granted; download interception does not have a separate enable switch.\n- Chromium-family package uses a runtime probe for both topDomains and excludedTopDomains. Selected-site network enforcement is enabled only if the target browser preserves both conditions in a dynamic rule read-back.'
    ].join('\n') + '\n');
  }
  validateTargetPackage(packageDir, target);
  const archivePath = path.join(dist, `${folderName}.zip`);
  createArchive(packageDir, archivePath);
  verifyArchive(archivePath, folderName, 'manifest.json');
  console.log(`Built and verified ${archivePath}`);
}

for (const target of TARGETS) writeTargetPackage(target);

const sourceDir = path.join(dist, `LocalCache-Next-${version}-Source`);
fs.mkdirSync(sourceDir, { recursive: true });
for (const name of ['manifest.json', 'package.json', 'src', 'icons', 'rules', 'tests', 'tools', 'docs', 'README.md', 'CHANGELOG.md']) {
  const source = path.join(root, name);
  if (!fs.existsSync(source)) continue;
  if (name === 'tools') {
    fs.cpSync(source, path.join(sourceDir, name), {
      recursive: true,
      filter: (entry) => {
        const relative = path.relative(source, entry).split(path.sep);
        return !relative.includes('node_modules')
          && !(relative.includes('filter-benchmark') && relative.includes('results'));
      }
    });
  } else fs.cpSync(source, path.join(sourceDir, name), { recursive: true });
}
const sourceZipPath = path.join(dist, `LocalCache-Next-${version}-Source.zip`);
createArchive(sourceDir, sourceZipPath);
verifyArchive(sourceZipPath, path.basename(sourceDir), 'package.json');
console.log(`Built and verified ${sourceZipPath}`);
