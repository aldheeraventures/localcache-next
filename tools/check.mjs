import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(root, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const requiredPaths = [
  manifest.background.service_worker,
  ...(manifest.background.scripts ?? []),
  manifest.action.default_popup,
  manifest.options_ui.page,
  ...Object.values(manifest.icons),
  ...((manifest.declarative_net_request?.rule_resources ?? []).map((ruleset) => ruleset.path))
];
const missing = requiredPaths.filter((relativePath) => !fs.existsSync(path.join(root, relativePath)));
if (missing.length) {
  console.error('Missing manifest resources:', missing.join(', '));
  process.exitCode = 1;
}
if (manifest.manifest_version !== 3) throw new Error('The Chromium acceptance package must use Manifest V3.');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (manifest.version !== packageJson.version || manifest.version !== '1.0.1') {
  throw new Error('Manifest and package versions must both be 1.0.1 for the permission-driven activation release.');
}
const expectedPermissions = ['activeTab', 'declarativeNetRequest', 'scripting', 'storage'];
if ([...manifest.permissions].sort().join('|') !== expectedPermissions.sort().join('|')) {
  throw new Error('The browser-acceptance release must not add broad install-time permissions.');
}
if (!manifest.permissions.includes('declarativeNetRequest')) {
  throw new Error('The scoped protection engine requires declarativeNetRequest.');
}
if (manifest.permissions.includes('declarativeNetRequestWithHostAccess')) {
  throw new Error('Do not combine declarativeNetRequest and declarativeNetRequestWithHostAccess.');
}
if (Number(manifest.minimum_chrome_version) < 121) {
  throw new Error('The dual background.scripts/service_worker manifest requires Chromium 121+. Selected-site scope is separately runtime-probed.');
}
if (!manifest.background.scripts?.includes(manifest.background.service_worker) || manifest.background.type !== 'module') {
  throw new Error('The cross-browser background must declare matching module scripts and service_worker entries.');
}
if (!manifest.optional_permissions?.includes('alarms')) {
  throw new Error('Scheduled filter updates require the optional alarms permission.');
}
for (const [size, relativePath] of Object.entries(manifest.icons ?? {})) {
  const iconPath = path.join(root, relativePath);
  const icon = fs.readFileSync(iconPath);
  if (icon.length < 24 || icon.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error(`Manifest icon ${relativePath} is not a valid PNG.`);
  }
  const width = icon.readUInt32BE(16);
  const height = icon.readUInt32BE(20);
  if (width !== Number(size) || height !== Number(size)) {
    throw new Error(`Manifest icon ${relativePath} must be ${size}×${size}; found ${width}×${height}.`);
  }
}
const backupModule = fs.readFileSync(path.join(root, 'src/core/backup.js'), 'utf8');
const encryptedModule = fs.readFileSync(path.join(root, 'src/core/install-code.js'), 'utf8');
const identityModule = fs.readFileSync(path.join(root, 'src/core/install-identity.js'), 'utf8');
const dashboardHtml = fs.readFileSync(path.join(root, 'src/ui/dashboard.html'), 'utf8');
const dashboardJs = fs.readFileSync(path.join(root, 'src/ui/dashboard.js'), 'utf8');
const popupHtml = fs.readFileSync(path.join(root, 'src/ui/popup.html'), 'utf8');
const popupJs = fs.readFileSync(path.join(root, 'src/ui/popup.js'), 'utf8');
const downloadsHtml = fs.readFileSync(path.join(root, 'src/ui/downloads.html'), 'utf8');
if ((dashboardJs.match(/browserApi\.permissions\.request\(request\)/g) ?? []).length !== 1
  || /permissions\.request/.test(popupJs)
  || /permissions\.request\(\{/.test(dashboardJs)) {
  throw new Error('Optional permissions must use one combined dashboard request; popup and feature actions must not open separate permission prompts.');
}
if (!popupHtml.includes('Next · 1.0.1') || !popupHtml.includes('open-permissions')
  || popupHtml.includes('Protection controls are opt-in') || !downloadsHtml.includes('1.0.1 Downloads')) {
  throw new Error('The toolbar and Downloads surfaces must reflect the 1.0.1 permission-driven contract.');
}
if (!dashboardHtml.includes('Grant supported permissions') || !dashboardJs.includes('getDeclaredOptionalPermissions')
  || !dashboardJs.includes('browserApi.permissions.request(request)')) {
  throw new Error('The dashboard must own the combined optional-permission request.');
}
if (!backupModule.includes('BACKUP_FORMAT_VERSION') || !dashboardHtml.includes('profile-backup-panel')
  || !dashboardHtml.includes('install-identity-panel') || !dashboardJs.includes('COMMANDS.BACKUP_EXPORT')
  || !dashboardJs.includes('COMMANDS.BACKUP_IMPORT') || !dashboardJs.includes('COMMANDS.INSTALL_IDENTITY_GET')) {
  throw new Error('LocalCache profile backup/restore and Install Code UI wiring is incomplete.');
}
if (!encryptedModule.includes('AES-GCM') || !encryptedModule.includes('HKDF-SHA-256')
  || !encryptedModule.includes('additionalData') || !encryptedModule.includes('tagLength: 128')) {
  throw new Error('Encrypted backups must use authenticated AES-GCM with authenticated header metadata.');
}
if (!identityModule.includes("generateKey({ name: 'AES-GCM', length: 256 }, false") || !identityModule.includes('indexedDb')) {
  throw new Error('The Install Code must be wrapped using a non-exportable browser-stored key.');
}
if (manifest.permissions.includes('unlimitedStorage')) throw new Error('Do not add unlimitedStorage for the learning foundation.');
const rulesets = manifest.declarative_net_request?.rule_resources ?? [];
if (rulesets.length !== 2) throw new Error('Expected two independently managed static protection rulesets.');
const seenRulesetIds = new Set();
for (const ruleset of rulesets) {
  if (!ruleset.id || seenRulesetIds.has(ruleset.id)) throw new Error('Static ruleset IDs must be unique.');
  seenRulesetIds.add(ruleset.id);
  if (ruleset.enabled !== false) throw new Error('Static protection rulesets must start disabled in the manifest and be enabled by permission-aware runtime reconciliation.');
  const parsedRules = JSON.parse(fs.readFileSync(path.join(root, ruleset.path), 'utf8'));
  const seenRuleIds = new Set();
  for (const rule of parsedRules) {
    if (!Number.isInteger(rule.id) || rule.id <= 0 || seenRuleIds.has(rule.id)) throw new Error(`Invalid or duplicate rule ID in ${ruleset.path}.`);
    seenRuleIds.add(rule.id);
    if (!Number.isInteger(rule.priority) || rule.priority <= 0) throw new Error(`Invalid rule priority in ${ruleset.path}.`);
    if (!['block', 'allow'].includes(rule.action?.type)) throw new Error(`Unsupported starter action in ${ruleset.path}.`);
    if (!Array.isArray(rule.condition?.resourceTypes) || rule.condition.resourceTypes.length === 0) throw new Error(`Rule resourceTypes missing in ${ruleset.path}.`);
    const allowedResourceTypes = new Set(['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other']);
    if (rule.condition.resourceTypes.some((type) => !allowedResourceTypes.has(type))) throw new Error(`Unknown resource type in ${ruleset.path}.`);
    if (rule.condition.regexFilter !== undefined) throw new Error(`Regex rules are excluded from the first conservative protection release: ${ruleset.path}.`);
    if (!rule.condition.requestDomains && !rule.condition.initiatorDomains && !rule.condition.urlFilter) throw new Error(`Rule has no explicit match condition in ${ruleset.path}.`);
    if (rule.condition.domainType !== undefined && !['firstParty', 'thirdParty'].includes(rule.condition.domainType)) throw new Error(`Invalid domainType in ${ruleset.path}.`);
    for (const key of ['requestDomains', 'initiatorDomains']) {
      if (rule.condition[key] !== undefined && (!Array.isArray(rule.condition[key]) || rule.condition[key].length === 0 || rule.condition[key].some((domain) => typeof domain !== 'string' || !/^[a-z0-9.-]+$/.test(domain)))) {
        throw new Error(`Invalid ${key} list in ${ruleset.path}.`);
      }
    }
    if (rule.condition.urlFilter !== undefined && (typeof rule.condition.urlFilter !== 'string' || !rule.condition.urlFilter.length)) throw new Error(`Invalid urlFilter in ${ruleset.path}.`);
  }
}
if (seenRulesetIds.has('ruleset_query_clean')) throw new Error('Query cleaning is deliberately deferred from the first protection release.');

if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error('Manifest version must be semver.');

const jsFiles = [];
function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && full.endsWith('.js')) jsFiles.push(full);
  }
}
walk(path.join(root, 'src'));
for (const file of jsFiles) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    console.error(result.stderr || result.stdout);
    process.exitCode = 1;
  }
}

const contentScript = fs.readFileSync(path.join(root, 'src/content/click-observer.js'), 'utf8');
if (!contentScript.includes('event.isTrusted')) throw new Error('Click observer must ignore synthetic events.');
if (contentScript.includes('localStorage') || contentScript.includes('fetch(')
  || /(?:innerText|textContent|outerHTML|innerHTML)/.test(contentScript)) {
  throw new Error('The observer must not persist, transmit or read page text/markup.');
}
if (!contentScript.includes('learning:observer-status') || !contentScript.includes('learning:record-ad-hint')
  || !contentScript.includes('querySelectorAll') || !contentScript.includes('sentKinds')) {
  throw new Error('The bounded, eligibility-gated ad marker observer is incomplete.');
}
const learningStore = fs.readFileSync(path.join(root, 'src/core/learning-store.js'), 'utf8');
if (!learningStore.includes('LEARNING_SCHEMA_VERSION = 2') || !learningStore.includes('sanitizeLegacyLearningStateV1')
  || !learningStore.includes('AES-GCM') || !learningStore.includes('HKDF-SHA-256')
  || !learningStore.includes('setSignalFeedback')) {
  throw new Error('The encrypted v0.8 learning vault, v0.7 migration or user-feedback storage is incomplete.');
}
const clickIntent = fs.readFileSync(path.join(root, 'src/protection/click-intent.js'), 'utf8');
if (!clickIntent.includes('windowIntentsByTab') || !clickIntent.includes('group.ambiguous')
  || !clickIntent.includes('group.expiresAt') || !clickIntent.includes('drainWindowSignals')) {
  throw new Error('Exact-click duplicate-window correlation and ambiguity handling is incomplete.');
}
const intelligenceUi = dashboardHtml.includes('learning-intelligence-list')
  && dashboardHtml.includes('learning-report-ad') && dashboardJs.includes('COMMANDS.LEARNING_SIGNAL_FEEDBACK')
  && dashboardJs.includes('COMMANDS.LEARNING_REPORT_AD');
if (!intelligenceUi) throw new Error('Behaviour intelligence and user-feedback dashboard wiring is incomplete.');

if (process.exitCode) process.exit(process.exitCode);
if (manifest.content_scripts !== undefined) throw new Error('Optional site access must use dynamic content-script registration, not static all-site injection.');

const downloadsPage = fs.readFileSync(path.join(root, 'src/ui/downloads.html'), 'utf8');
const downloadsUi = fs.readFileSync(path.join(root, 'src/ui/downloads-manager.js'), 'utf8');
const downloadsCore = fs.readFileSync(path.join(root, 'src/protection/download-manager.js'), 'utf8');
if (!downloadsPage.includes('downloads-manager') || !downloadsUi.includes("localcache-open-settings")
  || downloadsUi.includes("api.permissions, 'request'") || !downloadsUi.includes('saveAs: true') || !downloadsUi.includes('onCreated') || !downloadsUi.includes('onChanged')
  || !downloadsCore.includes('summarizeDownloadItem') || !downloadsCore.includes('retryTargetAvailable')) {
  throw new Error('The optional native download manager UI, progress refresh and privacy-safe item adapter are incomplete.');
}
if (!downloadsUi.includes('does not delete the downloaded file') || !downloadsUi.includes('does not declare a file safe')) {
  throw new Error('The download manager must explain history-only removal and native browser safety boundaries.');
}
if (!downloadsUi.includes('does not expose the Downloads API methods required by LocalCache')) {
  throw new Error('Unsupported browser targets must receive a capability-neutral download-manager message.');
}
if (manifest.optional_permissions?.includes('downloads') !== true) throw new Error('The downloads API must remain an optional permission.');
if (manifest.permissions.includes('downloads')) throw new Error('Downloads must not be an install-time permission.');
if (manifest.optional_permissions?.includes('webNavigation') !== true) throw new Error('Navigation monitoring must remain an optional permission.');
if (manifest.permissions.includes('webNavigation')) throw new Error('webNavigation must not be requested at install time.');
if (!manifest.optional_host_permissions?.includes('http://*/*') || !manifest.optional_host_permissions?.includes('https://*/*')) throw new Error('HTTP and HTTPS host access must remain optional.');
const dynamicContentScript = fs.readFileSync(path.join(root, 'src/platform/content-script-lifecycle.js'), 'utf8');
if (!dynamicContentScript.includes('src/content/click-observer.js')) throw new Error('Dynamic observer registration must reference the click observer script.');

if (!manifest.permissions.includes('scripting')) throw new Error('Dynamic content-script registration requires the scripting permission.');
if (!manifest.permissions.includes('activeTab')) throw new Error('The quick popup needs temporary access to the user-invoked tab.');
if (manifest.permissions.includes('tabs')) throw new Error('Avoid broad tabs metadata access; use activeTab and optional host permissions.');
const lifecycle = fs.readFileSync(path.join(root, 'src/platform/content-script-lifecycle.js'), 'utf8');
if (!lifecycle.includes('registerContentScripts') || !lifecycle.includes('unregisterContentScripts')) throw new Error('Content-script permission lifecycle must support registration and revocation.');

const autoEnrollment = fs.readFileSync(path.join(root, 'src/core/learning-auto-enrollment.js'), 'utf8');
const serviceWorker = fs.readFileSync(path.join(root, 'src/background/service-worker.js'), 'utf8');
if (!learningStore.includes('autoEnroll: true') || learningStore.includes('async setAutoEnroll(') || learningStore.includes('async setEnabled(')) {
  throw new Error('Encrypted learning storage must default to permission-derived automatic enrollment.');
}
if (!dashboardHtml.includes('learning-auto-enroll-status') || dashboardHtml.includes('id=\"learning-auto-enroll\"')
  || dashboardJs.includes('LEARNING_SET_AUTO_ENROLL')) {
  throw new Error('Automatic enrollment must be permission-derived, without a separate global switch.');
}
if (!autoEnrollment.includes('tabActive !== true') || !autoEnrollment.includes('incognito !== false')
  || !autoEnrollment.includes('MAX_LEARNING_SITES') || !autoEnrollment.includes('shouldExcludeLearningUrl')) {
  throw new Error('Automatic enrollment must enforce active-tab, private-mode, sensitive-URL and site-limit safeguards.');
}
if (!serviceWorker.includes('getAutoEnrollmentHostname') || !serviceWorker.includes('browserApi.tabs.onActivated.addListener(onActivatedTab)')) {
  throw new Error('Automatic enrollment must be integrated with top-level navigation and active-tab visits.');
}

const capabilityAdapter = fs.readFileSync(path.join(root, 'src/platform/network-capabilities.js'), 'utf8');
if (!capabilityAdapter.includes('topDomains') || !capabilityAdapter.includes('excludedTopDomains')
  || !capabilityAdapter.includes('probeTopDomainConditions') || !capabilityAdapter.includes('adaptDnrRuleForTarget')) {
  throw new Error('Browser-aware DNR capability probing and rule adaptation must be present.');
}
const operaMatcher = fs.readFileSync(path.join(root, 'src/protection/webrequest-rule-matcher.js'), 'utf8');
if (!operaMatcher.includes('decideWebRequestAction') || !operaMatcher.includes('condition.domainType')) {
  throw new Error('Opera webRequest fallback and conservative unsupported-condition handling are incomplete.');
}
const popupPolicy = fs.readFileSync(path.join(root, 'src/protection/popup-policy.js'), 'utf8');
const popupTargets = fs.readFileSync(path.join(root, 'src/protection/popup-targets.js'), 'utf8');
const popupManager = fs.readFileSync(path.join(root, 'src/background/service-worker.js'), 'utf8');
if (!popupPolicy.includes('user-blocklist') || !popupPolicy.includes('user-allowlist')
  || !popupPolicy.includes('confirmed-same-click-duplicate') || !popupManager.includes('SET_POPUP_MODE')
  || !popupManager.includes('onCreatedNavigationTarget') || !popupManager.includes('tabs.remove')
  || !popupManager.includes('onCommittedNavigation') || !popupManager.includes('popupTargets.get')) {
  throw new Error('The conservative popup protection policy and browser navigation integration are incomplete.');
}
if (!popupTargets.includes('maxTargets') || !popupTargets.includes('expiresAt') || !popupTargets.includes('sourceTabId')) {
  throw new Error('Popup final-destination recheck must use a bounded, expiring tab-ID registry.');
}
if (!manifest.optional_permissions?.includes('downloads')) throw new Error('The downloads API must remain an optional permission.');
if (!manifest.optional_permissions?.includes('webNavigation')) throw new Error('Popup navigation observation must remain optional.');
if (!manifest.optional_permissions?.includes('webRequest')) throw new Error('Exact-click redirect correlation requires optional webRequest observation.');
const downloadQueue = fs.readFileSync(path.join(root, 'src/protection/download-queue.js'), 'utf8');
const downloadTransfer = fs.readFileSync(path.join(root, 'src/protection/download-transfer.js'), 'utf8');
const downloadIntents = fs.readFileSync(path.join(root, 'src/protection/download-click-intents.js'), 'utf8');
const downloadStore = fs.readFileSync(path.join(root, 'src/protection/download-job-store.js'), 'utf8');
const downloadCoordinator = fs.readFileSync(path.join(root, 'src/background/download-coordinator.js'), 'utf8');
const downloadQueueUi = fs.readFileSync(path.join(root, 'src/ui/download-queue-view.js'), 'utf8');
if (!downloadQueue.includes('DOWNLOAD_QUEUE_LIMIT = 100') || !downloadQueue.includes('DOWNLOAD_MAX_SEGMENTS = 256')
  || !downloadQueue.includes('isSensitiveDownloadUrl') || !downloadQueue.includes('findDuplicateJob')) {
  throw new Error('The bounded queue, exact-URL duplicate policy or sensitive-context exclusions are incomplete.');
}
if (!downloadStore.includes('AES-GCM') || !downloadStore.includes('PBKDF2') || !downloadStore.includes('markRecovered')
  || !downloadStore.includes('putSegment') || !downloadStore.includes('urlCipher')) {
  throw new Error('Persistent encrypted queue recovery and segment storage are incomplete.');
}
if (!downloadIntents.includes('recordRedirect') || !downloadIntents.includes('requestId')
  || !downloadIntents.includes('click.ambiguous') || !downloadIntents.includes('EARLY_REQUEST_WINDOW_MS')
  || !downloadIntents.includes('DOWNLOAD_PATH') || !downloadCoordinator.includes('onBeforeRedirect')) {
  throw new Error('Download adoption must follow only exact request IDs and observed redirects, without buffering unrelated URLs.');
}
if (!downloadTransfer.includes('Content-Range') || !downloadTransfer.includes('If-Range')
  || !downloadTransfer.includes('parseStrongValidator') || !downloadTransfer.includes('response.status !== 206')) {
  throw new Error('Segmented transfers must verify exact byte ranges, strong validators and partial response status.');
}
if (!downloadCoordinator.includes('ensureRecoveredState') || !downloadCoordinator.includes('hasStorageBudget')
  || !downloadCoordinator.includes('startNativeFallback') || !downloadCoordinator.includes('DOWNLOAD_JOB_CONCURRENCY')) {
  throw new Error('Queue recovery, storage guardrails, concurrency bounds and native fallback are incomplete.');
}
if (!downloadQueueUi.includes('showSaveFilePicker') || !downloadQueueUi.includes('getFile()')
  || !downloadQueueUi.includes('savedHasher.digest()') || !downloadQueueUi.includes('Paste the fresh HTTP/HTTPS')) {
  throw new Error('Verified save/read-back or explicit fresh-URL recovery UI is incomplete.');
}

console.log(`Checks passed: MV3 base manifest, dual background declaration, ${requiredPaths.length} manifest resources, ${jsFiles.length} JavaScript files.`);

const filterEngineParser = path.join(root, 'src/protection/filter-engine/parser.js');
const filterEngineCompiler = path.join(root, 'src/protection/filter-engine/dnr-compiler.js');
if (!fs.existsSync(filterEngineParser) || !fs.existsSync(filterEngineCompiler)) {
  throw new Error('The v0.14 filter-engine parser and DNR compiler must be present.');
}
const filterEngineIndex = fs.readFileSync(path.join(root, 'src/protection/filter-engine/index.js'), 'utf8');
if (!filterEngineIndex.includes('parseFilterList') || !filterEngineIndex.includes('compileFilterListToDnr')) {
  throw new Error('The filter-engine core exports are incomplete.');
}

const evidenceSummary = fs.readFileSync(path.join(root, 'src/core/evidence-summary.js'), 'utf8');
if (!evidenceSummary.includes('summarizeDailyEvidence') || !evidenceSummary.includes('formatEvidenceFrequency')
  || !dashboardJs.includes('summarizeDailyEvidence') || !dashboardJs.includes('formatEvidenceFrequency')) {
  throw new Error('The v0.9 distinct-day evidence summary is not wired into the review dashboard.');
}
