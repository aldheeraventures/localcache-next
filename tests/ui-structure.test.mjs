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


test('dashboard exposes independent opt-in switches for supported protection categories', () => {
  const dashboard = fs.readFileSync(new URL('../src/ui/dashboard.html', import.meta.url), 'utf8');
  assert.match(dashboard, /id="protection-ads-toggle"/);
  assert.match(dashboard, /id="protection-crypto-toggle"/);
  assert.match(dashboard, /id="protection-engine-status"/);
  assert.match(dashboard, /Query-parameter cleaning/);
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
  assert.match(dashboardJs, /permissions\.request\(\{ origins: \[pattern\] \}\)/);
});


test('protection dashboard exposes explicit selected-site and all-site scope', () => {
  assert.ok(ids(dashboardHtml).has('protection-scope'));
  assert.ok(ids(dashboardHtml).has('protect-current-site'));
  assert.ok(ids(dashboardHtml).has('protected-sites-list'));
  assert.match(dashboardHtml, /Selected websites \(recommended\)/);
  assert.match(dashboardHtml, /All websites/);
  assert.match(dashboardHtml, /Selected-site network scoping is runtime-checked/);
  assert.match(dashboardHtml, /choose All websites to activate network rules/);
  assert.match(dashboardJs, /SET_PROTECTION_SCOPE/);
  assert.match(dashboardJs, /SET_PROTECTED_SITE/);
  assert.match(dashboardJs, /REMOVE_PROTECTED_SITE/);
});

test('dashboard offers opt-in automatic filter updates with fixed intervals', () => {
  assert.match(dashboardJs, /FILTER_SET_SOURCE_SCHEDULE/);
  assert.match(dashboardJs, /permissions\.request\(\{ permissions: \['alarms'\] \}\)/);
  assert.match(dashboardJs, /\[1, 3, 7, 14, 30\]/);
});

test('learning dashboard exposes explicit controls and communicates its privacy boundary', () => {
  for (const id of ['learning-enabled', 'learning-auto-enroll', 'learning-auto-enroll-status', 'learning-add-current', 'learning-sites-list', 'learning-clear', 'learning-status', 'learning-feedback', 'learning-report-ad', 'learning-report-site', 'learning-intelligence-list', 'learning-intelligence-feedback']) {
    assert.ok(ids(dashboardHtml).has(id), `expected learning dashboard element ${id}`);
  }
  assert.match(dashboardHtml, /Learning is off by default/);
  assert.match(dashboardHtml, /does not store full URLs/);
  assert.match(dashboardHtml, /No automatic actions in this release/);
  assert.match(dashboardHtml, /coarse ad-like page markers/);
  assert.match(dashboardJs, /LEARNING_SIGNAL_FEEDBACK/);
  assert.match(dashboardJs, /LEARNING_REPORT_AD/);
  assert.match(dashboardJs, /LEARNING_SET_ENABLED/);
  assert.match(dashboardJs, /LEARNING_SET_AUTO_ENROLL/);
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
  for (const id of ['first-run-setup', 'recommended-setup', 'setup-later', 'recommended-setup-status']) {
    assert.ok(ids(dashboardHtml).has(id), `expected dashboard element ${id}`);
  }
  assert.match(dashboardHtml, /Enable all supported services/);
  assert.match(dashboardHtml, /Smart caching, adaptive optimization, performance insights, website intelligence and repair are not included/);
  assert.match(dashboardHtml, /The Downloads permission and download interception permissions are separate opt-ins/);
  assert.match(dashboardJs, /permissions\.request\(\{[\s\S]*permissions: \['webNavigation', 'alarms'\][\s\S]*origins: \['http:\/\/\*\/\*', 'https:\/\/\*\/\*'\]/);
  assert.match(dashboardJs, /ENABLE_RECOMMENDED_SETUP/);
});

test('first installation opens the dashboard, while extension updates do not reopen onboarding', () => {
  const worker = fs.readFileSync(new URL('../src/background/service-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /runtime\.onInstalled\?\.addListener/);
  assert.match(worker, /details\?\.reason !== 'install'/);
  assert.match(worker, /welcome=1/);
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
