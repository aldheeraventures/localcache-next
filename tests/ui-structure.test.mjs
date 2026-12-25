import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const popupHtml = fs.readFileSync(new URL('../src/ui/popup.html', import.meta.url), 'utf8');
const popupJs = fs.readFileSync(new URL('../src/ui/popup.js', import.meta.url), 'utf8');
const dashboardHtml = fs.readFileSync(new URL('../src/ui/dashboard.html', import.meta.url), 'utf8');
const dashboardJs = fs.readFileSync(new URL('../src/ui/dashboard.js', import.meta.url), 'utf8');

function ids(html) { return new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1])); }
function usedIds(js) { return [...js.matchAll(/byId\('([^']+)'\)/g)].map((match) => match[1]); }

test('popup script references existing unique element IDs', () => {
  const available = ids(popupHtml);
  assert.equal(available.size, [...popupHtml.matchAll(/\bid="([^"]+)"/g)].length, 'popup IDs must be unique');
  for (const id of usedIds(popupJs)) assert.ok(available.has(id), `popup ID ${id} should exist`);
});

test('dashboard script references existing unique element IDs', () => {
  const available = ids(dashboardHtml);
  assert.equal(available.size, [...dashboardHtml.matchAll(/\bid="([^"]+)"/g)].length, 'dashboard IDs must be unique');
  for (const id of usedIds(dashboardJs)) assert.ok(available.has(id), `dashboard ID ${id} should exist`);
});

test('dashboard navigation destinations all have a corresponding view', () => {
  const navViews = [...dashboardHtml.matchAll(/data-view="([^"]+)"/g)].map((match) => match[1]);
  for (const name of navViews) assert.match(dashboardHtml, new RegExp(`id="view-${name}"`));
});


test('dashboard keeps the originating website tab context when opened by the extension', () => {
  assert.match(dashboardJs, /getDashboardSourceTabId\(window\.location\.search\)/);
  assert.match(dashboardJs, /sourceTabId/);
  assert.match(popupJs, /COMMANDS\.OPEN_DASHBOARD/);
});


test('packaged protection categories have no separate activation switches', () => {
  assert.doesNotMatch(dashboardHtml, /id="protection-ads-toggle"|id="protection-crypto-toggle"/);
  assert.match(dashboardHtml, /id="protection-engine-status"/);
  assert.match(dashboardHtml, /active by default/);
  assert.match(dashboardHtml, /Query-parameter cleaning/);
});

test('dashboard exposes manual filter-source management and matched-rule diagnostics', () => {
  for (const id of ['filter-source-url', 'filter-source-name', 'filter-source-publisher', 'filter-source-publisher-url', 'filter-source-license', 'filter-source-license-url', 'filter-source-add', 'filter-source-list', 'matched-rules-check', 'matched-rules-results']) {
    assert.ok(ids(dashboardHtml).has(id), `expected dashboard element ${id}`);
  }
  assert.match(dashboardJs, /FILTER_ADD_SOURCE/);
  assert.match(dashboardJs, /FILTER_UPDATE_SOURCE/);
  assert.match(dashboardJs, /FILTER_SET_SOURCE_ENABLED/);
  assert.match(dashboardJs, /FILTER_SET_SOURCE_REVIEWED/);
  assert.match(dashboardJs, /FILTER_UPDATE_SOURCE_DETAILS/);
  assert.match(dashboardJs, /domainPreview/);
  assert.match(dashboardJs, /conditionSummary/);
  assert.match(dashboardJs, /FILTER_REMOVE_SOURCE/);
  assert.match(dashboardJs, /PROTECTION_GET_MATCHED_RULES/);
  assert.match(dashboardJs, /hasFilterSourcePermission/);
  assert.doesNotMatch(dashboardJs, /permissions\.request\(\{ origins:/);
});


test('protection dashboard exposes explicit selected-site and all-site scope', () => {
  assert.ok(ids(dashboardHtml).has('protection-scope'));
  assert.ok(ids(dashboardHtml).has('protect-current-site'));
  assert.ok(ids(dashboardHtml).has('protected-sites-list'));
  assert.match(dashboardHtml, /Selected websites/);
  assert.match(dashboardHtml, /All websites/);
  assert.match(dashboardHtml, /Selected-site network scoping is runtime-checked/);
  assert.match(dashboardHtml, /choose All websites to activate network rules/);
  assert.match(dashboardJs, /SET_PROTECTION_SCOPE/);
  assert.match(dashboardJs, /SET_PROTECTED_SITE/);
  assert.match(dashboardJs, /REMOVE_PROTECTED_SITE/);
});

test('dashboard offers opt-in automatic filter updates with fixed intervals', () => {
  assert.match(dashboardJs, /FILTER_SET_SOURCE_SCHEDULE/);
  assert.match(dashboardJs, /permissions\.contains\(\{ permissions: \['alarms'\] \}\)/);
  assert.doesNotMatch(dashboardJs, /permissions\.request\(\{ permissions: \['alarms'\] \}\)/);
  assert.match(dashboardJs, /\[1, 3, 7, 14, 30\]/);
});

test('learning dashboard exposes explicit controls and communicates its privacy boundary', () => {
  for (const id of ['learning-auto-enroll-status', 'learning-add-current', 'learning-sites-list', 'learning-clear', 'learning-status', 'learning-feedback', 'learning-report-ad', 'learning-report-site', 'learning-intelligence-list', 'learning-intelligence-feedback']) {
    assert.ok(ids(dashboardHtml).has(id), `expected learning dashboard element ${id}`);
  }
  assert.match(dashboardHtml, /Local learning is active by default/);
  assert.match(dashboardHtml, /does not store full URLs/);
  assert.match(dashboardHtml, /No automatic actions in this release/);
  assert.match(dashboardHtml, /coarse ad-like page markers/);
  assert.match(dashboardJs, /LEARNING_SIGNAL_FEEDBACK/);
  assert.match(dashboardJs, /LEARNING_REPORT_AD/);
  assert.doesNotMatch(dashboardJs, /LEARNING_SET_ENABLED|LEARNING_SET_AUTO_ENROLL/);
  assert.doesNotMatch(dashboardHtml, /id="learning-enabled"|id="learning-auto-enroll"/);
  assert.match(dashboardJs, /LEARNING_SET_SITE/);
  assert.match(dashboardJs, /LEARNING_REMOVE_SITE/);
  assert.match(dashboardJs, /LEARNING_CLEAR/);
});


test('learning dashboard exposes the automatically generated local briefing', () => {
  for (const id of ['learning-briefing-summary', 'learning-briefing-list']) {
    assert.ok(ids(dashboardHtml).has(id), `expected learning briefing element ${id}`);
  }
  assert.match(dashboardHtml, /LOCAL AUTOMATION/);
  assert.match(dashboardHtml, /whenever Learning opens or refreshes/);
  assert.match(dashboardJs, /buildLearningBriefing\(learning\)/);
  assert.match(dashboardHtml, /never decides to block, close or rewrite anything/);
});


test('first-run dashboard exposes one recommended setup action and honest service limits', () => {
  for (const id of ['first-run-setup', 'recommended-setup', 'recommended-setup-status']) {
    assert.ok(ids(dashboardHtml).has(id), `expected dashboard element ${id}`);
  }
  assert.match(dashboardHtml, /Grant supported permissions/);
  assert.match(dashboardHtml, /Core Web Vitals/);
  assert.match(dashboardHtml, /Cache and optimization engine/);
  assert.match(dashboardHtml, /NOT YET IMPLEMENTED/);
  assert.match(dashboardJs, /SITE_INSIGHTS_GET/);
  assert.match(dashboardHtml, /Downloads, alarms and webRequest enable the download workflow/);
  assert.match(dashboardJs, /browserApi\.permissions\.request\(request\)/);
  assert.match(dashboardJs, /getDeclaredOptionalPermissions/);
  assert.doesNotMatch(dashboardJs, /ENABLE_RECOMMENDED_SETUP/);
});

test('first installation opens the dashboard, while extension updates do not reopen onboarding', () => {
  const worker = fs.readFileSync(new URL('../src/background/service-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /runtime\.onInstalled\?\.addListener/);
  assert.match(worker, /details\?\.reason === 'install'/);
  assert.match(worker, /welcome=1/);
  assert.match(worker, /reconcileAllServices\('worker-start'\)/);
  assert.match(worker, /downloadCoordinator\.initialize\(\)/);
  assert.match(worker, /runtime\.onStartup\?\.addListener/);
  assert.match(worker, /permissions\.onAdded\?\.addListener/);
  assert.match(worker, /permissions\.onRemoved\?\.addListener/);
});


test('toolbar popup exposes a permission-gated active downloads snapshot and manager shortcut', () => {
  for (const id of ['quick-downloads-state', 'quick-downloads-list', 'open-downloads-inline']) {
    assert.ok(ids(popupHtml).has(id), `expected popup element ${id}`);
  }
  assert.match(popupJs, /refreshActiveDownloads/);
  assert.match(popupJs, /permissions, 'contains'/);
  assert.match(popupJs, /downloads, 'search'/);
  assert.match(popupJs, /summarizeDownloadItem/);
  assert.match(popupJs, /open-downloads-inline/);
});


test('toolbar popup routes permission consent to the single dashboard flow', () => {
  assert.ok(ids(popupHtml).has('open-permissions'));
  assert.ok(ids(popupHtml).has('permission-copy'));
  assert.doesNotMatch(popupJs, /permissions\.request/);
  assert.doesNotMatch(popupHtml, /grant-site-access|Enable on websites|Protection controls are opt-in/);
  assert.match(popupJs, /open-permissions/);
  assert.match(popupHtml, /Next · 1\.0\.2/);
});

test('dashboard is the sole combined permission request surface outside Opera adapter', () => {
  assert.equal((dashboardJs.match(/browserApi\.permissions\.request\(request\)/g) ?? []).length, 1);
  assert.doesNotMatch(dashboardJs, /permissions\.request\(\{\s*permissions:\s*\['alarms'\]/);
  assert.doesNotMatch(dashboardJs, /permissions\.request\(\{\s*origins:/);
});


test('performance and health views expose local observation, privacy and clear-data controls', () => {
  for (const id of ['metric-ttfb', 'metric-fcp', 'metric-lcp', 'metric-inp', 'metric-cls', 'health-failed-resources', 'health-script-errors', 'health-rejections', 'health-long-tasks', 'health-technologies', 'health-review-hints', 'site-insights-clear', 'insights-sites-list', 'site-custom-css-host', 'site-custom-css-input', 'site-custom-css-preview', 'site-custom-css-undo', 'site-custom-css-save', 'site-custom-css-clear', 'site-custom-css-feedback']) {
    assert.ok(ids(dashboardHtml).has(id), `expected site insights element ${id}`);
  }
  assert.match(dashboardHtml, /does not rewrite requests or change page behavior/);
  assert.match(dashboardHtml, /does not include page text, form contents, stack traces or full resource URLs/);
  assert.match(dashboardJs, /SITE_INSIGHTS_CLEAR/);
  assert.match(dashboardJs, /formatTechnologyName/);
  assert.match(dashboardJs, /analyzeSiteHealth/);
  assert.match(dashboardHtml, /Safety-limited editor/);
  assert.match(dashboardHtml, /not encrypted/);
  assert.match(dashboardJs, /SITE_CSS_PREVIEW/);
  assert.match(dashboardJs, /SITE_CSS_SAVE/);
});