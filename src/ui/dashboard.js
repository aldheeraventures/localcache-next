import { browserApi, sendMessage } from '../platform/browser-api.js';
import { COMMANDS } from '../shared/constants.js';
import { ENCRYPTED_BACKUP_FORMAT } from '../core/install-code.js';
import { formatEvidenceFrequency, summarizeDailyEvidence } from '../core/evidence-summary.js';
import { buildLearningBriefing } from '../core/learning-briefing.js';
import { analyzeSiteHealth } from '../core/site-health-analysis.js';
import { validateFilterSourceUrl, validateFilterMetadataUrl } from '../protection/filter-source-store.js';
import { normalizePopupHostname } from '../protection/popup-policy.js';
import { getDashboardSourceTabId } from './dashboard-context.js';
import { initializeDownloadManager } from './downloads-manager.js';

const byId = (id) => document.getElementById(id);
let state = null;
let siteInsights = [];
const sourceTabId = getDashboardSourceTabId(window.location.search);
const welcomeMode = new URLSearchParams(window.location.search).get('welcome') === '1';
const downloadsManager = initializeDownloadManager(byId('downloads-manager'), browserApi);

const titles = {
  overview: 'Overview', protection: 'Protection', downloads: 'Downloads',
  performance: 'Performance', health: 'Website health', learning: 'Learning', websites: 'Websites', settings: 'Settings & privacy'
};

function showView(name) {
  document.querySelectorAll('.view').forEach((view) => view.classList.toggle('active', view.id === `view-${name}`));
  document.querySelectorAll('.nav-item[data-view]').forEach((button) => button.classList.toggle('active', button.dataset.view === name));
  byId('page-title').textContent = titles[name] ?? 'Overview';
  byId('breadcrumb-current').textContent = (titles[name] ?? 'Overview').toUpperCase();
  downloadsManager?.setVisible(name === 'downloads');
  if (name === 'health') refreshSiteCustomCss().catch(() => {});
}

function renderState(next) {
  state = next;
  const host = state.currentSite;
  byId('current-host').textContent = host ?? 'No website detected';
  byId('website-entry').textContent = host ?? 'No standard website tab detected.';
  byId('current-site-description').textContent = host
    ? state.currentSitePaused ? 'LocalCache is paused for this website.' : state.currentSiteProtected ? 'This website is in your selected protection scope.' : 'This website is not in your selected protection scope.'
    : 'Open a regular HTTP or HTTPS website to see its site-level preference.';
  const activeProtection = Object.values(state.protection?.activeCategories ?? {}).some(Boolean);
  byId('current-site-status').textContent = !host ? 'UNAVAILABLE' : state.currentSitePaused ? 'PAUSED' : activeProtection && state.currentSiteProtected ? 'PROTECTED' : !state.globalEnabled ? 'GLOBAL OFF' : 'NOT SELECTED';
  byId('site-toggle').disabled = !host;
  byId('site-toggle-secondary').disabled = !host;
  const label = state.currentSitePaused ? 'Resume on this website' : 'Pause on this website';
  byId('site-toggle').textContent = label;
  byId('site-toggle-secondary').textContent = label;
  byId('global-preference').checked = state.globalEnabled;
  renderProtection();
  renderPopupProtection();
  const capabilities = state.permissions ?? {};
  const missingPermissions = Object.entries(capabilities).filter(([, granted]) => granted === false).map(([name]) => name);
  byId('host-access-status').textContent = missingPermissions.length
    ? `Not granted: ${missingPermissions.join(', ')}. Eligible services remain inactive.`
    : 'All declared optional permissions are granted. Supported services reconcile automatically.';
  byId('grant-site-access').textContent = missingPermissions.length ? 'Review supported permissions' : 'Permissions granted';
  byId('grant-site-access').disabled = missingPermissions.length === 0;
  byId('global-toggle').textContent = `LocalCache: ${state.globalEnabled ? 'On' : 'Off'}`;
}


function formatMetricMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return value >= 1_000 ? `${(value / 1_000).toFixed(2)} s` : `${Math.round(value)} ms`;
}

function formatTechnologyName(value) {
  return ({
    nextjs: 'Next.js', nuxt: 'Nuxt', aspnet: 'ASP.NET', jquery: 'jQuery',
    react: 'React', vue: 'Vue', angular: 'Angular', svelte: 'Svelte',
    wordpress: 'WordPress', shopify: 'Shopify', drupal: 'Drupal', magento: 'Magento',
    webflow: 'Webflow', wix: 'Wix', squarespace: 'Squarespace', laravel: 'Laravel',
    django: 'Django', rails: 'Rails', gatsby: 'Gatsby', astro: 'Astro', bootstrap: 'Bootstrap'
  })[value] ?? value;
}

function setMetric(id, value, suffix = '') {
  const element = byId(id);
  if (element) element.textContent = value === null || value === undefined ? '—' : `${value}${suffix}`;
}

function renderSiteInsights() {
  const hostname = state?.currentSite;
  const current = siteInsights.find((site) => site.hostname === hostname) ?? null;
  const latest = current?.latest ?? null;
  const metrics = latest?.metrics ?? {};
  const counts = latest?.counts ?? {};
  const healthFindings = analyzeSiteHealth(current);

  byId('insights-performance-host').textContent = hostname ?? 'No website selected';
  byId('insights-health-host').textContent = hostname ?? 'No website selected';
  const active = state?.siteInsightsEnabled === true && state?.globalEnabled === true && !state?.currentSitePaused;
  for (const id of ['insights-performance-status', 'insights-health-status']) {
    const pill = byId(id);
    pill.textContent = !active ? 'NOT COLLECTING' : latest ? 'LOCAL SAMPLE' : 'WAITING FOR DATA';
    pill.className = `status-pill ${latest ? 'status-success' : 'status-neutral'}`;
  }

  setMetric('metric-ttfb', formatMetricMs(metrics.ttfbMs));
  setMetric('metric-fcp', formatMetricMs(metrics.fcpMs));
  setMetric('metric-lcp', formatMetricMs(metrics.lcpMs));
  setMetric('metric-inp', formatMetricMs(metrics.inpMs));
  setMetric('metric-cls', typeof metrics.cls === 'number' ? metrics.cls.toFixed(3) : '—');

  byId('insights-performance-note').textContent = !hostname
    ? 'Open the dashboard from the LocalCache toolbar on a regular website tab.'
    : !active
      ? 'Site observation is paused because LocalCache is globally off, the site is paused, or website permissions are unavailable.'
      : !latest
        ? 'No sample has been recorded for this website yet. Reload the website after granting host access, then allow it to finish loading.'
        : `${latest.samples} early-session sample(s) on ${latest.day}. Later interactions and layout shifts may be missed; these are not official field scores or a guarantee of site quality.`;
  byId('insights-performance-resource-summary').textContent = latest
    ? `${counts.resources ?? 0} resources · ${counts.scriptResources ?? 0} scripts · ${counts.stylesheetResources ?? 0} stylesheets · ${counts.imageResources ?? 0} images · ${counts.fontResources ?? 0} fonts · ${counts.fetchResources ?? 0} fetch/XHR · ${Math.round((counts.transferBytes ?? 0) / 1024)} KB reported transfer size · ${counts.longTasks ?? 0} long task(s) / ${Math.round(counts.longTaskDurationMs ?? 0)} ms.`
    : 'Resource and long-task summaries will appear after an eligible page sample.';

  setMetric('health-failed-resources', counts.failedResources ?? null);
  setMetric('health-script-errors', counts.scriptErrors ?? null);
  setMetric('health-rejections', counts.unhandledRejections ?? null);
  setMetric('health-long-tasks', counts.longTasks ?? null);
  byId('insights-health-note').textContent = !hostname
    ? 'Open the dashboard from the LocalCache toolbar on a regular website tab.'
    : !active
      ? 'Site observation is paused. Existing local summaries remain available until you clear them.'
      : latest
        ? `Coarse early-session browser signals from ${latest.samples} sample(s) on ${latest.day}. Error counts do not include message text, URLs or stack traces.`
        : 'No health sample recorded yet. Reload the website after granting host access.';

  const technologyList = byId('health-technologies');
  technologyList.replaceChildren();
  if (!latest?.technologies?.length) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = 'No supported technology markers detected in the latest local sample.';
    technologyList.append(empty);
  } else {
    for (const item of latest.technologies) {
      const chip = document.createElement('span');
      chip.className = 'technology-chip';
      chip.textContent = formatTechnologyName(item);
      technologyList.append(chip);
    }
  }

  const reviewHints = byId('health-review-hints');
  reviewHints.replaceChildren();
  for (const finding of healthFindings) {
    const card = document.createElement('article');
    card.className = 'insight-hint';
    const heading = document.createElement('div');
    heading.className = 'insight-hint-heading';
    const title = document.createElement('strong');
    title.textContent = finding.title;
    const level = document.createElement('span');
    level.className = `insight-hint-level insight-hint-${finding.level}`;
    level.textContent = finding.level === 'attention' ? 'Attention' : finding.level === 'review' ? 'Review' : 'Informational';
    heading.append(title, level);
    const evidence = document.createElement('p');
    evidence.className = 'muted small';
    evidence.textContent = finding.evidence;
    const nextStep = document.createElement('p');
    nextStep.className = 'muted small';
    nextStep.textContent = finding.nextStep;
    card.append(heading, evidence, nextStep);
    reviewHints.append(card);
  }
  if (!healthFindings.length) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = hostname ? 'No current sample is available to review.' : 'Open the dashboard from a normal website tab to review a site sample.';
    reviewHints.append(empty);
  }

  byId('insights-site-count').textContent = siteInsights.length
    ? `${siteInsights.length} website(s) have local summaries. ${siteInsights.reduce((sum, site) => sum + site.totalSamples, 0)} page sample(s) stored.`
    : 'No local site observations yet.';
  const sitesList = byId('insights-sites-list');
  sitesList.replaceChildren();
  if (!siteInsights.length) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = 'No observations yet. Eligible pages are sampled after host access is granted.';
    sitesList.append(empty);
  } else {
    for (const site of [...siteInsights].sort((a, b) => (b.latest?.day ?? '').localeCompare(a.latest?.day ?? '')).slice(0, 12)) {
      const row = document.createElement('div');
      row.className = 'protected-site-row';
      const name = document.createElement('span');
      name.textContent = site.hostname;
      const detail = document.createElement('small');
      detail.className = 'muted';
      detail.textContent = `${site.totalSamples} sample(s) · ${site.daysObserved} day(s)`;
      const content = document.createElement('div');
      content.append(name, detail);
      const latestDate = document.createElement('span');
      latestDate.className = 'muted small';
      latestDate.textContent = site.latest?.day ?? '';
      row.append(content, latestDate);
      sitesList.append(row);
    }
  }
}

async function refreshSiteInsights() {
  const response = await sendMessage({ type: COMMANDS.SITE_INSIGHTS_GET });
  if (!response?.ok) throw new Error(response?.error ?? 'Could not load local site insights.');
  siteInsights = Array.isArray(response.sites) ? response.sites : [];
  renderSiteInsights();
}

let savedSiteCss = '';

function updateSiteCssControls() {
  const available = Boolean(state?.currentSite && sourceTabId !== null && state?.globalEnabled && !state?.currentSitePaused);
  for (const id of ['site-custom-css-input', 'site-custom-css-preview', 'site-custom-css-undo', 'site-custom-css-save', 'site-custom-css-clear']) {
    const element = byId(id);
    if (element) element.disabled = !available;
  }
  byId('site-custom-css-host').textContent = state?.currentSite ?? 'No website selected';
  byId('site-custom-css-status').textContent = savedSiteCss ? 'SAVED LOCALLY' : 'NOT APPLIED';
}

async function refreshSiteCustomCss() {
  if (sourceTabId === null || !state?.currentSite) {
    savedSiteCss = '';
    byId('site-custom-css-input').value = '';
    updateSiteCssControls();
    return;
  }
  const response = await sendMessage({
    type: COMMANDS.SITE_CSS_GET,
    sourceTabId,
    hostname: state.currentSite
  });
  if (!response?.ok) {
    byId('site-custom-css-feedback').textContent = response?.error ?? 'Custom CSS is unavailable for this tab.';
    return;
  }
  savedSiteCss = response.css ?? '';
  byId('site-custom-css-input').value = savedSiteCss;
  byId('site-custom-css-feedback').textContent = savedSiteCss
    ? 'Saved CSS loaded for this exact hostname. Preview edits before saving them.'
    : 'No custom CSS is saved for this website.';
  updateSiteCssControls();
}

async function previewSiteCustomCss() {
  const css = byId('site-custom-css-input').value;
  const button = byId('site-custom-css-preview');
  button.disabled = true;
  try {
    const result = await sendMessage({ type: COMMANDS.SITE_CSS_PREVIEW, sourceTabId, hostname: state.currentSite, css });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not preview custom CSS.');
    byId('site-custom-css-feedback').textContent = result.applied
      ? `${result.ruleCount} CSS rule(s) previewed on this tab only. The saved version has not changed.`
      : 'Preview could not reach the website tab. Reload the website, then try again.';
  } catch (error) {
    byId('site-custom-css-feedback').textContent = error.message;
  } finally {
    button.disabled = !state?.currentSite || sourceTabId === null || !state?.globalEnabled || state?.currentSitePaused;
  }
}

async function undoSiteCustomCssPreview() {
  if (sourceTabId === null || !state?.currentSite) return;
  try {
    const result = await sendMessage({ type: COMMANDS.SITE_CSS_PREVIEW, sourceTabId, hostname: state.currentSite, css: '' });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not undo the preview.');
    byId('site-custom-css-feedback').textContent = 'Temporary preview removed. Saved CSS remains unchanged.';
  } catch (error) {
    byId('site-custom-css-feedback').textContent = error.message;
  }
}

async function saveSiteCustomCss() {
  const button = byId('site-custom-css-save');
  button.disabled = true;
  try {
    const result = await sendMessage({
      type: COMMANDS.SITE_CSS_SAVE,
      sourceTabId,
      hostname: state.currentSite,
      css: byId('site-custom-css-input').value
    });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not save custom CSS.');
    savedSiteCss = result.css ?? '';
    byId('site-custom-css-feedback').textContent = result.applied
      ? 'Custom CSS saved locally for this hostname and applied to the current tab.'
      : 'Custom CSS saved. Reload the website to apply it to this tab.';
    updateSiteCssControls();
  } catch (error) {
    byId('site-custom-css-feedback').textContent = error.message;
  } finally {
    button.disabled = !state?.currentSite || sourceTabId === null || !state?.globalEnabled || state?.currentSitePaused;
  }
}

async function clearSiteCustomCss() {
  if (!state?.currentSite || sourceTabId === null) return;
  if (!window.confirm(`Remove saved custom CSS for ${state.currentSite}?`)) return;
  const button = byId('site-custom-css-clear');
  button.disabled = true;
  try {
    const result = await sendMessage({ type: COMMANDS.SITE_CSS_CLEAR, sourceTabId, hostname: state.currentSite });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not remove saved CSS.');
    savedSiteCss = '';
    byId('site-custom-css-input').value = '';
    byId('site-custom-css-feedback').textContent = result.applied
      ? 'Saved custom CSS removed and cleared from the current tab.'
      : 'Saved custom CSS removed. Reload the website to clear its current styles.';
    updateSiteCssControls();
  } catch (error) {
    byId('site-custom-css-feedback').textContent = error.message;
  } finally {
    button.disabled = !state?.currentSite || sourceTabId === null || !state?.globalEnabled || state?.currentSitePaused;
  }
}

async function clearSiteInsights() {
  const accepted = window.confirm('Clear all locally stored site performance and health summaries? This cannot be undone.');
  if (!accepted) return;
  const button = byId('site-insights-clear');
  button.disabled = true;
  try {
    const result = await sendMessage({ type: COMMANDS.SITE_INSIGHTS_CLEAR });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not clear local site insights.');
    siteInsights = [];
    renderSiteInsights();
    byId('site-insights-feedback').textContent = 'All local site insights were cleared.';
  } catch (error) {
    byId('site-insights-feedback').textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function renderProtectedSites() {
  const list = byId('protected-sites-list');
  const sites = Array.isArray(state?.protectedSites) ? state.protectedSites : [];
  const scope = state?.preferences?.protectionScope === 'all-sites' ? 'all-sites' : 'selected-sites';
  byId('protection-scope').value = scope;
  byId('protection-scope-pill').textContent = scope === 'all-sites' ? 'ALL WEBSITES' : 'SELECTED SITES';
  const selectedScopeUnavailable = scope === 'selected-sites' && state?.protection?.scopeSupported === false;
  byId('protection-scope-description').textContent = scope === 'all-sites'
    ? 'Network rules can apply on every website. This is the broadest mode; switch back to Selected websites to restrict them where your browser supports it.'
    : selectedScopeUnavailable
      ? 'This browser package cannot safely enforce the selected-website scope. Switch to All websites to activate network rules, or keep the categories off.'
      : `Requests associated with selected websites and their subdomains are filtered, including eligible embedded frames. Up to ${state?.protection?.protectedSiteLimit ?? 20} websites can be selected.`;

  const canAddCurrent = Boolean(state?.currentSite && sourceTabId !== null && !state.currentSiteProtected);
  byId('protect-current-site').disabled = !canAddCurrent || scope === 'all-sites';
  byId('protect-current-site').textContent = state?.currentSiteProtected ? 'Already protected' : 'Protect this website';
  byId('current-protection-site-label').textContent = state?.currentSite ?? 'Current website';
  byId('current-protection-site-status').textContent = !state?.currentSite
    ? 'Open the dashboard from a normal website tab to add it.'
    : scope === 'all-sites' ? 'All websites are in scope.'
      : state.currentSiteProtected ? 'This website is included in your selected protection scope.'
        : sourceTabId === null ? 'Open this dashboard from the LocalCache toolbar on the website to add it.'
          : 'This website is not currently protected.';

  list.replaceChildren();
  if (!sites.length) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = scope === 'all-sites' ? 'No explicit sites are saved. All websites are covered by the selected scope.' : 'No websites selected. Add the current website to activate selected-site protection.';
    list.append(empty);
    return;
  }
  const heading = document.createElement('p');
  heading.className = 'muted small';
  heading.textContent = `${sites.length} of ${state?.protection?.protectedSiteLimit ?? 20} selected websites`;
  list.append(heading);
  for (const hostname of sites) {
    const row = document.createElement('div');
    row.className = 'protected-site-row';
    const name = document.createElement('span');
    name.textContent = hostname;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button button-secondary';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        const result = await sendMessage({ type: COMMANDS.REMOVE_PROTECTED_SITE, hostname });
        if (!result?.ok) throw new Error(result?.error ?? 'Could not remove this website from protection.');
        await refresh();
      } catch (error) {
        byId('protection-feedback').textContent = error.message;
        remove.disabled = false;
      }
    });
    row.append(name, remove);
    list.append(row);
  }
}

function renderPopupDomainList(containerId, domains, listName) {
  const container = byId(containerId);
  container.replaceChildren();
  if (!domains.length) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = 'No domains added.';
    container.append(empty);
    return;
  }
  for (const hostname of domains) {
    const row = document.createElement('div');
    row.className = 'protected-site-row';
    const name = document.createElement('span');
    name.textContent = hostname;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button button-secondary';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        const result = await sendMessage({ type: COMMANDS.SET_POPUP_DOMAIN_RULE, hostname, list: listName, enabled: false });
        if (!result?.ok) throw new Error(result?.error ?? 'Could not remove popup domain.');
        await refresh();
      } catch (error) {
        byId('popup-protection-feedback').textContent = error.message;
        remove.disabled = false;
      }
    });
    row.append(name, remove);
    container.append(row);
  }
}

function renderPopupProtection() {
  const popup = state?.popupProtection ?? {};
  const preferences = state?.preferences ?? {};
  const mode = ['off', 'enforce'].includes(preferences.popupProtectionMode) ? preferences.popupProtectionMode : 'enforce';
  byId('popup-protection-mode').value = mode;
  byId('popup-protection-mode').disabled = popup.supported === false;
  byId('popup-protection-status').textContent = !popup.supported
    ? 'This browser does not expose the required navigation event or tab-removal API in this package.'
    : !popup.globalEnabled && mode !== 'off'
      ? 'Paused by the LocalCache master switch. Your popup settings are saved but no popup actions are active.'
      : !popup.hasNavigationAccess && mode !== 'off'
        ? 'Permission is missing. Review the consolidated permissions in Settings or grant webNavigation in browser extension settings.'
        : mode === 'off' ? 'Off. LocalCache will not inspect or close popup targets.'
          : `Enforcement active. ${popup.session?.blocked ?? 0} popup target(s) closed this session. Only your blocklist and confirmed exact same-click duplicate destinations are eligible.`;
  if (popup.supported && popup.finalCommitRecheck === false && mode !== 'off') {
    byId('popup-protection-status').textContent += ' This browser package cannot recheck a final URL after an about:blank popup; only the initial target URL can be checked.';
  }
  byId('popup-observation-status').textContent = popup.duplicateProtectionReady
    ? 'Exact-click observation is active. Duplicate protection can distinguish one intended destination from additional identical windows.'
    : 'Duplicate-popup detection needs both webNavigation and HTTP/HTTPS website access so LocalCache can identify the exact link clicked. Explicit blocked-domain rules work with webNavigation alone.';
  renderPopupDomainList('popup-blocked-list', preferences.popupBlockedDomains ?? [], 'blocked');
  renderPopupDomainList('popup-allowed-list', preferences.popupAllowedDomains ?? [], 'allowed');
}

async function addPopupDomainRule(listName) {
  const inputId = listName === 'blocked' ? 'popup-blocked-domain' : 'popup-allowed-domain';
  const input = byId(inputId);
  const hostname = normalizePopupHostname(input.value);
  if (!hostname) throw new Error('Enter a valid domain or HTTP/HTTPS origin without a path.');
  const result = await sendMessage({ type: COMMANDS.SET_POPUP_DOMAIN_RULE, hostname, list: listName, enabled: true });
  if (!result?.ok) throw new Error(result?.error ?? 'Could not save popup domain.');
  input.value = '';
  await refresh();
}

function renderProtection() {
  const protection = state?.protection;
  const preferences = state?.preferences ?? {};
  const active = protection?.activeCategories ?? {};
  const adsConfigured = true;
  const cryptoConfigured = true;
  const selectedScope = preferences.protectionScope !== 'all-sites';
  const activeCount = Number(active.adsAndTrackers === true) + Number(active.cryptominers === true);
  const noSitesNeeded = protection?.needsSiteSelection === true;

  const scopeUnavailable = selectedScope && protection?.scopeSupported === false;
  const scopeUnavailableText = 'Configured but inactive: this browser package cannot safely enforce selected-site scope. Switch to All websites to activate the network rules.';
  byId('protection-ads-status').textContent = active.adsAndTrackers ? `Active in ${selectedScope ? `${protection?.protectedSiteCount ?? 0} selected website(s)` : 'all websites'}. Reload pages to re-request resources under these rules.`
      : scopeUnavailable ? scopeUnavailableText
        : noSitesNeeded ? 'Configured, but add at least one website to activate selected-site protection.' : 'Configured but inactive; check the global switch or engine status.';
  byId('protection-crypto-status').textContent = active.cryptominers ? `Active in ${selectedScope ? `${protection?.protectedSiteCount ?? 0} selected website(s)` : 'all websites'}. Reload pages to re-request resources under these rules.`
      : scopeUnavailable ? scopeUnavailableText
        : noSitesNeeded ? 'Configured, but add at least one website to activate selected-site protection.' : 'Configured but inactive; check the global switch or engine status.';

  byId('protection-engine-status').textContent = !protection?.supported
    ? 'Protection API unavailable' : scopeUnavailable ? 'Selected-site scope unavailable'
      : noSitesNeeded ? 'Select a website to protect'
        : protection.synchronized ? `${activeCount} of 2 categories active` : 'Protection state needs attention';
  byId('protection-engine-pill').textContent = !protection?.supported
    ? 'UNAVAILABLE' : scopeUnavailable ? 'SCOPE LIMITED'
      : noSitesNeeded ? 'SITE NEEDED' : protection.synchronized ? (activeCount ? 'ACTIVE' : 'OFF') : 'CHECK SETTINGS';
  byId('protection-engine-pill').className = `status-pill ${protection?.synchronized && activeCount ? 'status-success' : 'status-neutral'}`;
  byId('protection-engine-description').textContent = protection?.error
    ?? (scopeUnavailable ? (protection?.scopeWarning ?? scopeUnavailableText)
      : noSitesNeeded ? 'You chose Selected websites. Add a website below to activate the configured categories.'
      : !state?.globalEnabled ? 'The global LocalCache switch is off; protection categories are configured but inactive.'
        : state?.currentSitePaused ? 'Protection is paused for this website. Other selected websites remain protected.'
          : activeCount ? `The selected packaged network rulesets are active in ${selectedScope ? 'your selected website scope' : 'all websites'}.`
            : 'Packaged network rules are configured, but this browser has not activated their required permission or scope.');
  renderProtectedSites();
}



const MAX_BACKUP_FILE_BYTES = 12 * 1024 * 1024;
let selectedBackupFile = null;
let visibleInstallCode = null;

function backupDateStamp(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function hideInstallCode() {
  visibleInstallCode = null;
  byId('install-code-value').textContent = '';
  byId('install-code-value').hidden = true;
  byId('install-code-copy').disabled = true;
  byId('install-code-reveal').textContent = 'Show Install Code';
  byId('install-code-feedback').textContent = 'The Install Code is hidden in this dashboard.';
}

async function revealInstallCode() {
  if (visibleInstallCode) {
    hideInstallCode();
    return;
  }
  const button = byId('install-code-reveal');
  button.disabled = true;
  byId('install-code-feedback').textContent = 'Unlocking your locally protected Install Code…';
  try {
    const result = await sendMessage({ type: COMMANDS.INSTALL_IDENTITY_GET });
    if (!result?.ok || typeof result.installCode !== 'string') {
      throw new Error(result?.error ?? 'Could not retrieve your Install Code.');
    }
    visibleInstallCode = result.installCode;
    byId('install-code-value').textContent = visibleInstallCode;
    byId('install-code-value').hidden = false;
    byId('install-code-copy').disabled = false;
    button.textContent = 'Hide Install Code';
    byId('install-code-feedback').textContent = 'Keep this code private. It is required to decrypt backups on another device.';
  } catch (error) {
    byId('install-code-feedback').textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function copyInstallCode() {
  if (!visibleInstallCode) return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(visibleInstallCode);
    } else {
      const temporary = document.createElement('textarea');
      temporary.value = visibleInstallCode;
      temporary.style.position = 'fixed';
      temporary.style.opacity = '0';
      document.body.append(temporary);
      temporary.select();
      const copied = document.execCommand('copy');
      temporary.remove();
      if (!copied) throw new Error('Clipboard access is unavailable. Select and copy the visible code instead.');
    }
    byId('install-code-feedback').textContent = 'Install Code copied. Store it somewhere private before moving to another device.';
  } catch (error) {
    byId('install-code-feedback').textContent = error.message;
  }
}

async function exportLocalCacheProfile() {
  const button = byId('backup-export');
  const feedback = byId('backup-feedback');
  button.disabled = true;
  feedback.textContent = 'Encrypting your LocalCache profile…';
  try {
    const result = await sendMessage({ type: COMMANDS.BACKUP_EXPORT });
    if (!result?.ok || !result.backup) throw new Error(result?.error ?? 'Could not export the LocalCache profile.');
    const blob = new Blob([JSON.stringify(result.backup)], { type: 'application/json' });
    if (blob.size > MAX_BACKUP_FILE_BYTES) throw new Error('The encrypted backup exceeds the 12 MB export limit.');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `LocalCache-Encrypted-Backup-${backupDateStamp()}.lcb`;
    link.style.display = 'none';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    const siteCount = result.summary?.protectedSites ?? 0;
    const sourceCount = result.summary?.filterSources ?? 0;
    const learningCount = result.summary?.learningSites ?? 0;
    feedback.textContent = `Encrypted backup downloaded · ${siteCount} selected website(s) · ${sourceCount} custom filter source(s) · ${learningCount} learning site(s). Keep your Install Code separately.`;
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function selectBackupFile(file) {
  selectedBackupFile = file ?? null;
  byId('backup-restore').disabled = !selectedBackupFile;
  byId('backup-install-code').value = '';
  byId('backup-file-name').textContent = selectedBackupFile
    ? `${selectedBackupFile.name} · ${(selectedBackupFile.size / 1024).toFixed(1)} KB`
    : 'No backup file selected.';
}

async function restoreLocalCacheProfile() {
  const button = byId('backup-restore');
  const feedback = byId('backup-feedback');
  if (!selectedBackupFile) {
    feedback.textContent = 'Choose a LocalCache backup file first.';
    return;
  }
  if (selectedBackupFile.size > MAX_BACKUP_FILE_BYTES) {
    feedback.textContent = 'The selected file exceeds the 12 MB import limit.';
    return;
  }

  button.disabled = true;
  feedback.textContent = 'Checking the backup file before making any changes…';
  try {
    let backup;
    try { backup = JSON.parse(await selectedBackupFile.text()); }
    catch { throw new Error('The selected file is not valid JSON.'); }

    const isEncrypted = backup?.format === ENCRYPTED_BACKUP_FORMAT;
    const isLegacy = backup?.format === 'localcache-next-backup';
    if (!isEncrypted && !isLegacy) throw new Error('This is not a supported LocalCache backup file.');

    const installCode = byId('backup-install-code').value.trim();
    const confirmation = isEncrypted
      ? (installCode
        ? 'Decrypt and restore this encrypted LocalCache backup with the Install Code you entered? This replaces the current LocalCache profile. The imported Install Code will become the identity for future backups on this device. A failed restore will attempt to put the previous profile back.'
        : 'Restore this encrypted backup using the Install Code already saved in this LocalCache installation? Leave the code field empty only when this is the same installation that created the backup. For another device, cancel and enter the original Install Code. The current profile will be replaced.' )
      : 'This v0.5.1 backup is unencrypted JSON. Anyone who obtains the file can read its contents. Restore it anyway? This replaces the current LocalCache profile. After restore, export a new encrypted backup.';
    if (!window.confirm(confirmation)) {
      feedback.textContent = 'Restore cancelled. Your current profile was not changed.';
      return;
    }

    feedback.textContent = isEncrypted
      ? 'Decrypting and validating the encrypted profile locally…'
      : 'Validating the older unencrypted profile…';
    const result = await sendMessage({
      type: COMMANDS.BACKUP_IMPORT,
      backup,
      ...(installCode ? { installCode } : {})
    });
    if (!result?.ok) throw new Error(result?.error ?? 'The backup could not be restored.');
    const summary = result.restored ?? {};
    const paused = summary.automaticUpdatesPaused ?? 0;
    const identityNote = summary.encryptedIdentityImported ? ' · Install Code imported' : '';
    feedback.textContent = `Restore complete · ${summary.protectedSites ?? 0} selected website(s) · ${summary.filterSources ?? 0} custom filter source(s) · ${summary.learningSites ?? 0} learning site(s) · ${paused} automatic update schedule(s) paused for permission review${identityNote}.`;
    hideInstallCode();
    selectBackupFile(null);
    byId('backup-file').value = '';
    await refresh();
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    button.disabled = !selectedBackupFile;
  }
}

async function refresh() {
  const response = await sendMessage({
    type: COMMANDS.GET_STATE,
    ...(sourceTabId === null ? {} : { sourceTabId })
  });
  if (!response?.ok) throw new Error(response?.error ?? 'Could not load state.');
  renderState(response.state);
  updateSiteCssControls();
  await refreshSiteInsights();
  await refreshSiteCustomCss().catch((error) => { byId('site-custom-css-feedback').textContent = error.message; });
  await refreshLearning();
  await refreshFilterSources();
}

function createSafeLink(label, href) {
  if (!href) return null;
  const link = document.createElement('a');
  link.href = href;
  link.textContent = label;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function buildFilterSourceItem(source) {
  const item = document.createElement('article');
  item.className = 'filter-source-item';
  const content = document.createElement('div');

  const titleRow = document.createElement('div');
  titleRow.className = 'filter-source-title-row';
  const title = document.createElement('h4');
  title.className = 'filter-source-name';
  title.textContent = source.name;
  const reviewBadge = document.createElement('span');
  const reviewed = source.reviewStatus === 'reviewed-by-user';
  reviewBadge.className = `filter-source-review${reviewed ? ' reviewed' : ''}`;
  reviewBadge.textContent = reviewed ? 'Reviewed by you' : 'Not reviewed';
  titleRow.append(title, reviewBadge);

  const url = document.createElement('p');
  url.className = 'filter-source-url';
  url.textContent = source.url;
  const meta = document.createElement('div');
  meta.className = 'filter-source-meta';
  const lastChecked = source.lastCheckedAt ? new Date(source.lastCheckedAt).toLocaleString() : 'Not checked';
  const activation = source.enabled && source.activeRuleCount === 0
    ? ' · Saved enabled, but waiting for the Ads & trackers category and selected protection scope' : '';
  meta.textContent = `${source.domainCount.toLocaleString()} domains · ${source.ruleCount} rules · ${source.unsupportedLineCount} unsupported lines · ${source.exceptionLineCount ?? 0} skipped exceptions · ${source.activeRuleCount} active rules · ${source.enabled ? 'Enabled' : 'Disabled'}${activation} · Checked: ${lastChecked}`;
  content.append(titleRow, url, meta);
  const scheduleSummary = document.createElement('p');
  scheduleSummary.className = 'muted small';
  scheduleSummary.textContent = source.autoUpdate
    ? `Automatic updates every ${source.updateIntervalDays} days · Next: ${source.nextUpdateAt ? new Date(source.nextUpdateAt).toLocaleString() : 'Not scheduled'}${source.updateFailureCount ? ` · Recent failures: ${source.updateFailureCount}` : ''}`
    : 'Automatic updates are off.';
  content.append(scheduleSummary);

  const attribution = document.createElement('div');
  attribution.className = 'filter-source-meta';
  attribution.textContent = `Publisher: ${source.publisher || 'Not provided'} · Licence: ${source.license || 'Not provided'}`;
  content.append(attribution);
  const links = document.createElement('div');
  links.className = 'filter-source-links';
  const publisherLink = createSafeLink('Publisher details ↗', source.publisherUrl);
  const licenseLink = createSafeLink('Licence reference ↗', source.licenseUrl);
  if (publisherLink) links.append(publisherLink);
  if (licenseLink) links.append(licenseLink);
  if (links.childElementCount) content.append(links);

  const trustNote = document.createElement('p');
  trustNote.className = 'filter-source-review-copy';
  trustNote.textContent = reviewed
    ? `You marked this source reviewed${source.reviewedAt ? ` on ${new Date(source.reviewedAt).toLocaleString()}` : ''}. LocalCache has not independently verified the publisher, licence or list safety.`
    : `${source.enabled ? 'This source is currently enabled but not marked reviewed by you. ' : ''}Not reviewed by you yet. Publisher and licence information is user-supplied and unverified. Inspect the domain sample and source terms before enabling.`;
  content.append(trustNote);

  const preview = document.createElement('details');
  preview.className = 'filter-source-preview';
  const summary = document.createElement('summary');
  const previewDomains = Array.isArray(source.domainPreview) ? source.domainPreview : [];
  summary.textContent = `Domain preview · showing ${previewDomains.length} of ${source.domainCount.toLocaleString()}`;
  preview.append(summary);
  const explanation = document.createElement('p');
  explanation.className = 'muted small';
  explanation.textContent = 'This is a sorted sample of accepted destination domains, not the full source. A matching domain may affect requests to any path on that domain.';
  preview.append(explanation);
  const domainList = document.createElement('ul');
  domainList.className = 'filter-domain-list';
  for (const domain of previewDomains) {
    const entry = document.createElement('li');
    entry.textContent = domain;
    domainList.append(entry);
  }
  if (!previewDomains.length) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = 'No domain sample is available. Update the source to rebuild its preview.';
    preview.append(empty);
  } else preview.append(domainList);
  if (source.domainCount > previewDomains.length) {
    const truncated = document.createElement('p');
    truncated.className = 'muted small';
    truncated.textContent = `${(source.domainCount - previewDomains.length).toLocaleString()} additional domains are not shown in this preview.`;
    preview.append(truncated);
  }
  content.append(preview);

  const edit = document.createElement('details');
  edit.className = 'filter-source-edit';
  const editSummary = document.createElement('summary');
  editSummary.textContent = 'Edit publisher & licence details';
  edit.append(editSummary);
  const editGrid = document.createElement('div');
  editGrid.className = 'filter-source-edit-grid';
  const editFields = [
    ['publisher', 'Publisher / maintainer', source.publisher ?? '', 120, 'text'],
    ['publisherUrl', 'Publisher website', source.publisherUrl ?? '', 2048, 'url'],
    ['license', 'Licence', source.license ?? '', 120, 'text'],
    ['licenseUrl', 'Licence reference URL', source.licenseUrl ?? '', 2048, 'url']
  ];
  const editInputs = {};
  for (const [key, labelText, value, maxLength, type] of editFields) {
    const label = document.createElement('label');
    label.textContent = labelText;
    const input = document.createElement('input');
    input.type = type;
    input.value = value;
    input.maxLength = maxLength;
    input.autocomplete = 'off';
    inputInputsPlaceholder(input, key);
    label.append(input);
    editGrid.append(label);
    editInputs[key] = input;
  }
  const saveDetails = document.createElement('button');
  saveDetails.type = 'button';
  saveDetails.className = 'button button-secondary';
  saveDetails.textContent = 'Save details';
  saveDetails.addEventListener('click', async () => {
    saveDetails.disabled = true;
    try {
      const details = Object.fromEntries(Object.entries(editInputs).map(([key, input]) => [key, input.value.trim()]));
      validateFilterMetadataUrl(details.publisherUrl, 'Publisher URL');
      validateFilterMetadataUrl(details.licenseUrl, 'Licence URL');
      const result = await sendMessage({ type: COMMANDS.FILTER_UPDATE_SOURCE_DETAILS, id: source.id, details });
      if (!result?.ok) throw new Error(result?.error ?? 'Could not save source details.');
      byId('filter-source-feedback').textContent = 'Source details saved. Review status was reset because attribution changed.';
      await refreshFilterSources();
    } catch (error) {
      byId('filter-source-feedback').textContent = error.message;
      saveDetails.disabled = false;
    }
  });
  edit.append(editGrid, saveDetails);
  content.append(edit);

  if ((source.exceptionLineCount ?? 0) > 0) {
    const warning = document.createElement('p');
    warning.className = 'muted small';
    warning.textContent = `Warning: ${source.exceptionLineCount} ABP exception lines are not applied. This may cause overblocking; review the source before enabling.`;
    content.append(warning);
  }
  if (source.lastError) {
    const error = document.createElement('p');
    error.className = 'muted small';
    error.textContent = `Source notice: ${source.lastError}`;
    content.append(error);
  }

  const actions = document.createElement('div');
  actions.className = 'filter-source-actions';
  const review = document.createElement('button');
  review.type = 'button';
  review.className = 'button button-secondary';
  review.textContent = reviewed ? 'Remove review' : 'Mark reviewed';
  review.addEventListener('click', async () => {
    const actionText = reviewed ? 'Remove your review mark?' : 'Have you inspected the publisher details, licence terms, domain preview and unsupported/exception counts? This records only your review. LocalCache does not verify the source or endorse it.';
    if (!window.confirm(actionText)) return;
    review.disabled = true;
    try {
      const result = await sendMessage({ type: COMMANDS.FILTER_SET_SOURCE_REVIEWED, id: source.id, reviewed: !reviewed });
      if (!result?.ok) throw new Error(result?.error ?? 'Could not update review status.');
      byId('filter-source-feedback').textContent = reviewed ? 'Review mark removed.' : 'Marked as reviewed by you. This is not a LocalCache endorsement.';
      await refreshFilterSources();
    } catch (error) {
      byId('filter-source-feedback').textContent = error.message;
      review.disabled = false;
    }
  });

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'button button-secondary';
  toggle.textContent = source.enabled ? 'Disable' : 'Enable';
  toggle.addEventListener('click', async () => {
    if (!source.enabled && !reviewed) {
      const accepted = window.confirm(`This source is not marked as reviewed by you. Publisher and licence details are not verified by LocalCache. Review the domain preview and source terms before enabling. Enable anyway?`);
      if (!accepted) return;
    }
    if (!source.enabled && (source.exceptionLineCount ?? 0) > 0) {
      const accepted = window.confirm(`${source.name} contains ${source.exceptionLineCount} ABP exception lines that LocalCache does not apply. This may block domains the list author intended to allow. Enable this source anyway?`);
      if (!accepted) return;
    }
    toggle.disabled = true;
    try {
      const result = await sendMessage({ type: COMMANDS.FILTER_SET_SOURCE_ENABLED, id: source.id, enabled: !source.enabled });
      if (!result?.ok) throw new Error(result?.error ?? 'Could not change filter source state.');
      byId('filter-source-feedback').textContent = `${source.name} ${!source.enabled ? 'enabled' : 'disabled'}.`;
      await refreshFilterSources();
    } catch (error) {
      byId('filter-source-feedback').textContent = error.message;
      toggle.disabled = false;
    }
  });

  const update = document.createElement('button');
  update.type = 'button';
  update.className = 'button button-secondary';
  update.textContent = 'Update';
  update.addEventListener('click', async () => {
    update.disabled = true;
    try {
      const url = new URL(source.url);
      const pattern = `${url.origin}/*`;
      const hasPermission = await browserApi.permissions.contains({ origins: [pattern] });
      if (!hasPermission) {
        throw new Error(`LocalCache does not have permission for ${url.hostname}. Review the combined supported-permissions request in Settings before updating this source.`);
      }
      const result = await sendMessage({ type: COMMANDS.FILTER_UPDATE_SOURCE, id: source.id });
      if (!result?.ok) throw new Error(result?.error ?? 'Could not update filter source.');
      byId('filter-source-feedback').textContent = result.source?.enabled === false && source.enabled
        ? `${source.name} was disabled because its content changed. Review the new domain preview before re-enabling.`
        : `${source.name} checked. ${result.source?.ruleCount ?? source.ruleCount} rules are available. If content changed, the review mark is reset.`;
      await refreshFilterSources();
    } catch (error) {
      byId('filter-source-feedback').textContent = error.message;
      await refreshFilterSources().catch(() => {});
      update.disabled = false;
    }
  });

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'button button-secondary';
  remove.textContent = 'Remove';
  remove.addEventListener('click', async () => {
    if (!window.confirm(`Remove ${source.name} and its LocalCache rules?`)) return;
    remove.disabled = true;
    try {
      const result = await sendMessage({ type: COMMANDS.FILTER_REMOVE_SOURCE, id: source.id });
      if (!result?.ok) throw new Error(result?.error ?? 'Could not remove filter source.');
      byId('filter-source-feedback').textContent = `${source.name} removed.`;
      await refreshFilterSources();
    } catch (error) {
      byId('filter-source-feedback').textContent = error.message;
      remove.disabled = false;
    }
  });
  const scheduleInterval = document.createElement('select');
  scheduleInterval.className = 'filter-source-interval';
  scheduleInterval.setAttribute('aria-label', `Automatic update interval for ${source.name}`);
  for (const days of [1, 3, 7, 14, 30]) {
    const option = document.createElement('option');
    option.value = String(days);
    option.textContent = `Every ${days} day${days === 1 ? '' : 's'}`;
    scheduleInterval.append(option);
  }
  scheduleInterval.value = String([1, 3, 7, 14, 30].includes(source.updateIntervalDays) ? source.updateIntervalDays : 7);
  scheduleInterval.disabled = !source.enabled || !reviewed;

  const schedule = document.createElement('button');
  schedule.type = 'button';
  schedule.className = 'button button-secondary';
  schedule.textContent = source.autoUpdate ? 'Automatic updates: On' : 'Automatic updates: Off';
  schedule.disabled = !source.enabled || !reviewed;
  const saveSchedule = async (enabled) => {
    schedule.disabled = true;
    scheduleInterval.disabled = true;
    try {
      if (enabled) {
        const granted = await browserApi.permissions.contains({ permissions: ['alarms'] });
        if (!granted) throw new Error('The alarms permission is missing. Review the combined supported-permissions request in Settings; no separate permission prompt is shown here.');
      }
      const result = await sendMessage({
        type: COMMANDS.FILTER_SET_SOURCE_SCHEDULE,
        id: source.id,
        autoUpdate: enabled,
        intervalDays: Number(scheduleInterval.value)
      });
      if (!result?.ok) throw new Error(result?.error ?? 'Could not update the automatic-update schedule.');
      byId('filter-source-feedback').textContent = enabled
        ? `${source.name} will update automatically every ${scheduleInterval.value} days. This device may delay scheduled checks.`
        : `Automatic updates disabled for ${source.name}.`;
      await refreshFilterSources();
    } catch (error) {
      byId('filter-source-feedback').textContent = error.message;
      schedule.disabled = !source.enabled || !reviewed;
      scheduleInterval.disabled = !source.enabled || !reviewed;
    }
  };
  schedule.addEventListener('click', () => saveSchedule(!source.autoUpdate));
  scheduleInterval.addEventListener('change', () => saveSchedule(source.autoUpdate));

  actions.append(review, toggle, update, scheduleInterval, schedule, remove);
  item.append(content, actions);
  return item;
}

function inputInputsPlaceholder(input, key) {
  input.placeholder = ({
    publisher: 'Organization / maintainer', publisherUrl: 'https://publisher.example.org',
    license: 'CC0, GPL-3.0, custom', licenseUrl: 'https://example.org/license'
  })[key] ?? '';
}

function renderLearning(learning) {
  if (!learning) return;
  renderLearningBriefing(learning);
  const enabledSites = learning.sites.filter((site) => site.enabled);
  const totalObservations = learning.sites.reduce((total, site) => total + site.dailyVisits.reduce((sum, item) => sum + item.count, 0), 0);
  byId('learning-status-pill').textContent = 'ON · OBSERVE ONLY';
  byId('learning-status-pill').className = 'status-pill status-success';
  const accessReady = state?.clickObservationEnabled === true;
  byId('learning-status').textContent = !accessReady
      ? 'Learning is ready but inactive until website and navigation permissions are granted. Use the consolidated permission request in Settings.'
      : `${enabledSites.length} website(s) enrolled · ${totalObservations.toLocaleString()} approximate daily observations stored · observation only.`;

  const autoEnrollStatus = !accessReady
    ? 'Automatic enrollment becomes active as soon as the consolidated website and navigation permissions are granted.'
    : learning.sites.length >= 50
      ? 'Automatic enrollment is active. The 50-site limit is full; remove a site to make room for another.'
      : 'Automatic enrollment is active for eligible sites after a normal top-level visit; browser history is never read and open tabs are never enumerated.';
  byId('learning-auto-enroll-status').textContent = autoEnrollStatus;

  const currentHost = state?.currentSite ?? null;
  const enrolled = currentHost ? learning.sites.some((site) => site.hostname === currentHost) : false;
  byId('learning-current-site').textContent = currentHost ?? 'Current website unavailable';
  byId('learning-add-current').disabled = !currentHost || sourceTabId === null || !accessReady || enrolled || learning.sites.length >= 50;
  byId('learning-add-current').textContent = enrolled ? 'Already enrolled' : 'Add current website';
  const currentSiteRecord = currentHost ? learning.sites.find((site) => site.hostname === currentHost) : null;
  byId('learning-report-site').textContent = currentHost ?? 'Current website unavailable';
  byId('learning-report-ad').disabled = !currentHost || sourceTabId === null || !accessReady
    || !learning.enabled || !currentSiteRecord?.enabled;

  const list = byId('learning-sites-list');
  list.replaceChildren();
  if (!learning.sites.length) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = 'No websites enrolled yet. Eligible websites will be added after normal top-level visits when the required permissions are available.';
    list.append(empty);
    renderBehaviorLearning(learning);
    return;
  }
  for (const site of learning.sites) {
    const row = document.createElement('div');
    row.className = 'filter-source-item';
    const content = document.createElement('div');
    const title = document.createElement('h4');
    title.className = 'filter-source-name';
    title.textContent = site.hostname;
    const details = document.createElement('p');
    details.className = 'filter-source-meta';
    const count = site.dailyVisits.reduce((sum, item) => sum + item.count, 0);
    const latest = site.dailyVisits.length ? site.dailyVisits[site.dailyVisits.length - 1].day : 'No observations yet';
    details.textContent = `${site.enabled ? 'Enrolled' : 'Paused'} · ${count.toLocaleString()} approximate observations · Latest day: ${latest}`;
    content.append(title, details);
    const actions = document.createElement('div');
    actions.className = 'filter-source-actions';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'button button-secondary';
    toggle.textContent = site.enabled ? 'Pause' : 'Resume';
    toggle.addEventListener('click', async () => {
      toggle.disabled = true;
      try {
        const result = await sendMessage({ type: COMMANDS.LEARNING_SET_SITE, hostname: site.hostname, enabled: !site.enabled });
        if (!result?.ok) throw new Error(result?.error ?? 'Could not update this website.');
        byId('learning-feedback').textContent = `${site.hostname} learning ${site.enabled ? 'paused' : 'resumed'}.`;
        await refreshLearning();
      } catch (error) {
        byId('learning-feedback').textContent = error.message;
        toggle.disabled = false;
      }
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button button-secondary';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      if (!window.confirm(`Remove ${site.hostname} and delete its stored learning observations?`)) return;
      remove.disabled = true;
      try {
        const result = await sendMessage({ type: COMMANDS.LEARNING_REMOVE_SITE, hostname: site.hostname });
        if (!result?.ok) throw new Error(result?.error ?? 'Could not remove this website.');
        byId('learning-feedback').textContent = `${site.hostname} and its learning data were removed.`;
        await refreshLearning();
      } catch (error) {
        byId('learning-feedback').textContent = error.message;
        remove.disabled = false;
      }
    });
    actions.append(toggle, remove);
    row.append(content, actions);
    list.append(row);
  }
  renderBehaviorLearning(learning);
}

function renderLearningBriefing(learning) {
  const summary = byId('learning-briefing-summary');
  const list = byId('learning-briefing-list');
  if (!summary || !list) return;
  const briefing = buildLearningBriefing(learning);
  summary.replaceChildren();
  list.replaceChildren();

  const metrics = [
    ['Site enrollment ON', briefing.enabledSites],
    ['Visits · last 7 days', briefing.navigationObservationsLast7Days.toLocaleString()],
    ['Signals tracked', briefing.signalsTracked],
    ['Need feedback', briefing.needsFeedback],
    ['User-confirmed', briefing.userConfirmed],
    ['Recurring evidence', briefing.recurringSignals],
    ['Dismissed as normal', briefing.dismissed]
  ];
  for (const [label, value] of metrics) {
    const tile = document.createElement('div');
    tile.className = 'learning-briefing-metric';
    const number = document.createElement('strong');
    number.textContent = String(value);
    const caption = document.createElement('span');
    caption.textContent = label;
    tile.append(number, caption);
    summary.append(tile);
  }

  const intro = document.createElement('p');
  intro.className = 'muted small';
  intro.textContent = `Updated locally for ${briefing.generatedDay}. This briefing groups the last ${briefing.lookbackDays} days of navigation and the saved behaviour evidence. It does not change feedback, create rules or close tabs.`;
  list.append(intro);

  if (!briefing.learningEnabled) {
    const paused = document.createElement('p');
    paused.className = 'muted small';
    paused.textContent = 'Global learning is off. Existing evidence is retained and summarized, but no new observations are collected.';
    list.append(paused);
  }

  if (!briefing.recommendationCount) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = briefing.signalsTracked
      ? 'All saved behaviour signals have already been marked Not an ad or Intentional. No review suggestions are pending.'
      : 'No behaviour evidence is available yet. LocalCache will summarize eligible observations automatically as they arrive.';
    list.append(empty);
    return;
  }

  for (const item of briefing.recommendations) {
    const row = document.createElement('div');
    row.className = 'learning-briefing-item';
    const content = document.createElement('div');
    const title = document.createElement('strong');
    title.className = 'learning-briefing-title';
    title.textContent = `${item.hostname} · ${item.title}`;
    const meta = document.createElement('p');
    meta.className = 'filter-source-meta';
    const dayLabel = `${item.observationDays} distinct ${item.observationDays === 1 ? 'day' : 'days'}`;
    meta.textContent = `${item.observations.toLocaleString()} approximate observations · ${dayLabel} · ${item.frequency}`;
    const next = document.createElement('p');
    next.className = 'learning-briefing-next';
    next.textContent = item.nextStep;
    content.append(title, meta, next);
    const status = document.createElement('span');
    status.className = `learning-briefing-status ${item.disposition === 'user-confirmed' ? 'is-confirmed' : 'needs-feedback'}`;
    status.textContent = item.disposition === 'user-confirmed' ? 'User-confirmed' : 'Needs feedback';
    row.append(content, status);
    list.append(row);
  }

  if (briefing.omittedRecommendations > 0) {
    const more = document.createElement('p');
    more.className = 'muted small';
    more.textContent = `${briefing.omittedRecommendations} additional item(s) are summarized by the counters above. The detailed list is limited to ${briefing.recommendations.length} items.`;
    list.append(more);
  }
}

function addLearningFeedbackButton(actions, { hostname, signalType, kind, feedback, label, active }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `button ${active ? 'button-primary' : 'button-secondary'}`;
  button.textContent = label;
  button.disabled = active;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const result = await sendMessage({
        type: COMMANDS.LEARNING_SIGNAL_FEEDBACK, hostname, signalType, kind, feedback
      });
      if (!result?.ok) throw new Error(result?.error ?? 'Could not save learning feedback.');
      byId('learning-intelligence-feedback').textContent = 'Your feedback was saved locally and encrypted.';
      await refreshLearning();
    } catch (error) {
      byId('learning-intelligence-feedback').textContent = error.message;
      button.disabled = false;
    }
  });
  actions.append(button);
}

function renderBehaviorLearning(learning) {
  const list = byId('learning-intelligence-list');
  list.replaceChildren();
  const candidates = [];
  for (const site of learning.sites) {
    for (const signal of site.adSignals ?? []) {
      const evidence = summarizeDailyEvidence(signal.dailyObservations);
      candidates.push({ type: 'ad', hostname: site.hostname, signal, evidence });
    }
    for (const signal of site.windowSignals ?? []) {
      const evidence = summarizeDailyEvidence(signal.dailyObservations);
      candidates.push({ type: 'window', hostname: site.hostname, signal, evidence });
    }
  }
  if (!candidates.length) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = 'No behaviour candidates recorded yet. Enrolled sites may produce coarse ad-marker or exact-click multi-window evidence.';
    list.append(empty);
    return;
  }

  for (const candidate of candidates) {
    const { hostname, signal, evidence } = candidate;
    const frequency = formatEvidenceFrequency(evidence.observationDays);
    const dayCount = `${evidence.observationDays} distinct ${evidence.observationDays === 1 ? 'day' : 'days'}`;
    const latest = evidence.latestDay ?? 'No recent evidence';
    const row = document.createElement('div');
    row.className = 'filter-source-item';
    const content = document.createElement('div');
    const title = document.createElement('h4');
    title.className = 'filter-source-name';
    const details = document.createElement('p');
    details.className = 'filter-source-meta';
    const status = document.createElement('p');
    status.className = 'filter-source-meta';
    if (candidate.type === 'ad') {
      const labels = {
        'ad-marked-frame': 'Ad-marked frame',
        'ad-marked-container': 'Ad-marked page container',
        'known-ad-network-frame': 'Known ad-network frame',
        'user-reported-ad': 'Ad reported by you'
      };
      title.textContent = `${hostname} · ${labels[signal.kind] ?? 'Advertisement signal'}`;
      details.textContent = `${evidence.observations} approximate page observation(s) · ${dayCount} · Latest day: ${latest}`;
      status.textContent = `${frequency} · Feedback: ${signal.feedback}`;
    } else {
      title.textContent = `${hostname} · Multiple tabs from one click`;
      details.textContent = `${evidence.observations} correlated event(s) · Up to ${signal.maxTargets} new tabs in one event · ${dayCount} · Latest day: ${latest}`;
      status.textContent = `${frequency} · Feedback: ${signal.feedback}`;
    }
    content.append(title, details, status);
    const actions = document.createElement('div');
    actions.className = 'filter-source-actions';
    if (candidate.type === 'ad') {
      addLearningFeedbackButton(actions, {
        hostname, signalType: 'ad', kind: signal.kind, feedback: 'confirmed-ad',
        label: signal.feedback === 'confirmed-ad' ? 'Confirmed ad' : 'Yes, unwanted ad', active: signal.feedback === 'confirmed-ad'
      });
      addLearningFeedbackButton(actions, {
        hostname, signalType: 'ad', kind: signal.kind, feedback: 'not-ad',
        label: signal.feedback === 'not-ad' ? 'Not an ad' : 'Not an ad', active: signal.feedback === 'not-ad'
      });
    } else {
      addLearningFeedbackButton(actions, {
        hostname, signalType: 'window', kind: signal.kind, feedback: 'unwanted',
        label: signal.feedback === 'unwanted' ? 'Marked unwanted' : 'Unwanted', active: signal.feedback === 'unwanted'
      });
      addLearningFeedbackButton(actions, {
        hostname, signalType: 'window', kind: signal.kind, feedback: 'intentional',
        label: signal.feedback === 'intentional' ? 'Marked intentional' : 'Intentional', active: signal.feedback === 'intentional'
      });
    }
    row.append(content, actions);
    list.append(row);
  }
}

async function refreshLearning() {
  const result = await sendMessage({ type: COMMANDS.LEARNING_GET_STATE });
  if (!result?.ok) throw new Error(result?.error ?? 'Could not read encrypted learning settings.');
  renderLearning(result.learning);
}



async function refreshFilterSources() {
  const list = byId('filter-source-list');
  const response = await sendMessage({ type: COMMANDS.FILTER_GET_SOURCES });
  if (!response?.ok) throw new Error(response?.error ?? 'Could not load filter sources.');
  list.replaceChildren();
  if (!response.sources.length) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = 'No custom filter sources added. Starter LocalCache rules remain managed separately.';
    list.append(empty);
    return;
  }
  for (const source of response.sources) list.append(buildFilterSourceItem(source));
}

async function hasFilterSourcePermission(rawUrl) {
  const url = validateFilterSourceUrl(rawUrl);
  const pattern = `https://${url.hostname}/*`;
  return browserApi.permissions.contains({ origins: [pattern] });
}

async function addFilterSource() {
  const input = byId('filter-source-url');
  const nameInput = byId('filter-source-name');
  const button = byId('filter-source-add');
  const url = input.value.trim();
  const name = nameInput.value.trim();
  const details = {
    publisher: byId('filter-source-publisher').value.trim(),
    publisherUrl: byId('filter-source-publisher-url').value.trim(),
    license: byId('filter-source-license').value.trim(),
    licenseUrl: byId('filter-source-license-url').value.trim()
  };
  button.disabled = true;
  byId('filter-source-feedback').textContent = 'Checking the source against granted website access…';
  try {
    validateFilterMetadataUrl(details.publisherUrl, 'Publisher URL');
    validateFilterMetadataUrl(details.licenseUrl, 'Licence URL');
    const granted = await hasFilterSourcePermission(url);
    if (!granted) throw new Error('LocalCache does not have permission for this source host. Review the combined supported-permissions request in Settings.');
    const result = await sendMessage({ type: COMMANDS.FILTER_ADD_SOURCE, url, ...(name ? { name } : {}), details });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not add this filter source.');
    input.value = '';
    nameInput.value = '';
    byId('filter-source-publisher').value = '';
    byId('filter-source-publisher-url').value = '';
    byId('filter-source-license').value = '';
    byId('filter-source-license-url').value = '';
    byId('filter-source-feedback').textContent = `Added ${result.source.name}. It is disabled and marked not reviewed until you inspect its domain preview and source details.`;
    await refreshFilterSources();
  } catch (error) {
    byId('filter-source-feedback').textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function checkMatchedRules() {
  const button = byId('matched-rules-check');
  const output = byId('matched-rules-results');
  if (sourceTabId === null) {
    output.textContent = 'Open the dashboard from the LocalCache toolbar while viewing the website you want to inspect.';
    return;
  }
  button.disabled = true;
  output.textContent = 'Checking recent rule matches for this tab…';
  try {
    const result = await sendMessage({ type: COMMANDS.PROTECTION_GET_MATCHED_RULES, sourceTabId });
    if (!result?.ok) throw new Error(result?.error ?? 'Rule diagnostics are unavailable.');
    output.replaceChildren();
    if (!result.matches.length) {
      const empty = document.createElement('p');
      empty.className = 'muted small';
      empty.textContent = 'No recent LocalCache rule matches were returned for this tab. This does not prove that no protection rule is active.';
      output.append(empty);
    } else {
      for (const match of result.matches) {
        const row = document.createElement('div');
        row.className = 'matched-rule-row';
        const title = document.createElement('strong');
        title.textContent = match.label;
        const details = document.createElement('small');
        const time = match.timeStamp ? new Date(match.timeStamp).toLocaleTimeString() : 'Time unavailable';
        const actionLabel = ({ allow: 'Allow exception', block: 'Block rule', redirect: 'Redirect rule', modify: 'Header modification', unknown: 'Rule match' })[match.action] ?? 'Rule match';
        details.textContent = `${actionLabel} · ${match.actionType ?? 'action unknown'} · #${match.ruleId ?? 'unknown'} · ${time} · ${match.sourceStatus ?? 'Source status unavailable'}`;
        const explanation = document.createElement('p');
        explanation.className = 'matched-rule-explanation';
        explanation.textContent = match.explanation ?? 'The browser reported a match, but rule details are unavailable.';
        const condition = document.createElement('p');
        condition.className = 'matched-rule-condition';
        condition.textContent = match.conditionSummary ?? 'No condition details available.';
        row.append(title, details, explanation, condition);
        output.append(row);
      }
    }
  } catch (error) {
    output.textContent = `${error.message} Rule diagnostics depend on the matched-rule feedback available in this browser for the current tab.`;
  } finally {
    button.disabled = false;
  }
}

async function updateSitePreference() {
  if (!state?.currentSite) return;
  const result = await sendMessage({
    type: COMMANDS.SET_SITE_ENABLED,
    hostname: state.currentSite,
    enabled: state.currentSitePaused
  });
  if (!result?.ok) throw new Error(result?.error ?? 'Could not update site preference.');
  await refresh();
}

function closeFirstRunSetup() {
  byId('first-run-setup').hidden = true;
  const url = new URL(window.location.href);
  url.searchParams.delete('welcome');
  window.history.replaceState({}, '', url);
}

function getDeclaredOptionalPermissions() {
  const manifest = browserApi.runtime.getManifest();
  const rawPermissions = manifest.optional_permissions ?? [];
  const isOrigin = (value) => typeof value === 'string' && /^(https?|file):\/\//i.test(value);
  const permissions = [...new Set(rawPermissions.filter((value) => !isOrigin(value)))];
  const origins = [...new Set([...(manifest.optional_host_permissions ?? []), ...rawPermissions.filter(isOrigin)])];
  return { permissions, origins };
}

async function requestSupportedPermissions(statusElement, button) {
  const request = getDeclaredOptionalPermissions();
  if (!request.permissions.length && !request.origins.length) {
    statusElement.textContent = 'This browser package declares no optional permissions. Supported features are already at their package capability level.';
    return;
  }
  button.disabled = true;
  statusElement.textContent = 'Opening the browser permission request for all supported optional capabilities…';
  try {
    // This is the only broad optional-permission prompt. It is invoked directly
    // from the user's click, before any asynchronous permission preflight.
    await browserApi.permissions.request(request);
    const [hasAll, hasHostAccess, hasNavigationAccess] = await Promise.all([
      browserApi.permissions.contains(request),
      browserApi.permissions.contains({ origins: ['http://*/*', 'https://*/*'] }),
      browserApi.permissions.contains({ permissions: ['webNavigation'] })
    ]);
    await sendMessage({ type: COMMANDS.SYNC_SITE_ACCESS }).catch(() => null);
    await refresh();
    await refreshLearning();
    const granted = request.permissions.length + request.origins.length;
    statusElement.textContent = hasAll
      ? `All ${granted} declared permission item(s) are granted. Supported services have been reconciled automatically.`
      : `Partial permission grant. Website access: ${hasHostAccess ? 'granted' : 'missing'}; navigation access: ${hasNavigationAccess ? 'granted' : 'missing'}. Unavailable services remain inactive; review grants in browser extension settings.`;
    if (hasAll) closeFirstRunSetup();
  } catch (error) {
    statusElement.textContent = `${error.message} Any permissions already granted remain in browser extension settings.`;
  } finally {
    button.disabled = false;
  }
}

function enableRecommendedSetup() {
  return requestSupportedPermissions(byId('recommended-setup-status'), byId('recommended-setup'));
}

if (welcomeMode) {
  byId('first-run-setup').hidden = false;
  showView('overview');
}
byId('recommended-setup').addEventListener('click', () => enableRecommendedSetup());
byId('site-insights-clear').addEventListener('click', () => clearSiteInsights());
byId('site-custom-css-preview').addEventListener('click', () => previewSiteCustomCss());
byId('site-custom-css-undo').addEventListener('click', () => undoSiteCustomCssPreview());
byId('site-custom-css-save').addEventListener('click', () => saveSiteCustomCss());
byId('site-custom-css-clear').addEventListener('click', () => clearSiteCustomCss());

for (const button of document.querySelectorAll('.nav-item[data-view]')) {
  button.addEventListener('click', () => showView(button.dataset.view));
}

for (const buttonId of ['site-toggle', 'site-toggle-secondary']) {
  byId(buttonId).addEventListener('click', () => updateSitePreference().catch((error) => console.error(error)));
}

async function setGlobal(enabled) {
  const result = await sendMessage({ type: COMMANDS.SET_GLOBAL_ENABLED, enabled });
  if (!result?.ok) throw new Error(result?.error ?? 'Could not update global preference.');
  await refresh();
}

async function setProtectionScope(scope) {
  if (scope === 'all-sites' && state?.preferences?.protectionScope !== 'all-sites') {
    const accepted = window.confirm('All websites mode applies LocalCache network rules across every website. Your browser may warn that LocalCache can block content on any page. Continue?');
    if (!accepted) {
      byId('protection-scope').value = state?.preferences?.protectionScope ?? 'selected-sites';
      return;
    }
  }
  const result = await sendMessage({ type: COMMANDS.SET_PROTECTION_SCOPE, scope });
  if (!result?.ok) throw new Error(result?.error ?? 'Could not change protection scope.');
  byId('protection-feedback').textContent = scope === 'all-sites' ? 'Protection scope set to all websites.' : 'Protection scope set to selected websites.';
  await refresh();
}

byId('popup-protection-mode').addEventListener('change', async (event) => {
  const mode = event.currentTarget.value;
  const status = byId('popup-protection-feedback');
  event.currentTarget.disabled = true;
  try {
    if (mode !== 'off' && !state?.popupProtection?.hasNavigationAccess) {
      throw new Error('Review the consolidated optional permissions in Settings before enabling popup enforcement.');
    }
    const result = await sendMessage({ type: COMMANDS.SET_POPUP_MODE, mode });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not update popup protection.');
    status.textContent = `Popup protection mode set to ${mode}.`;
    await refresh();
  } catch (error) {
    status.textContent = error.message;
    event.currentTarget.value = state?.preferences?.popupProtectionMode ?? 'enforce';
  } finally {
    event.currentTarget.disabled = false;
  }
});

byId('popup-block-add').addEventListener('click', () => addPopupDomainRule('blocked')
  .catch((error) => { byId('popup-protection-feedback').textContent = error.message; }));
byId('popup-allow-add').addEventListener('click', () => addPopupDomainRule('allowed')
  .catch((error) => { byId('popup-protection-feedback').textContent = error.message; }));
for (const [inputId, listName] of [['popup-blocked-domain', 'blocked'], ['popup-allowed-domain', 'allowed']]) {
  byId(inputId).addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addPopupDomainRule(listName).catch((error) => { byId('popup-protection-feedback').textContent = error.message; });
    }
  });
}

byId('protection-scope').addEventListener('change', (event) => {
  setProtectionScope(event.currentTarget.value).catch((error) => {
    byId('protection-feedback').textContent = error.message;
    if (state) event.currentTarget.value = state.preferences.protectionScope;
  });
});

byId('protect-current-site').addEventListener('click', async () => {
  if (sourceTabId === null) {
    byId('protection-feedback').textContent = 'Open the dashboard from the LocalCache toolbar on the website you want to add.';
    return;
  }
  const button = byId('protect-current-site');
  button.disabled = true;
  try {
    const result = await sendMessage({ type: COMMANDS.SET_PROTECTED_SITE, sourceTabId });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not add the current website.');
    byId('protection-feedback').textContent = `${result.state?.currentSite ?? state.currentSite} added to the selected protection scope.`;
    await refresh();
  } catch (error) {
    byId('protection-feedback').textContent = error.message;
    button.disabled = false;
  }
});

byId('grant-site-access').addEventListener('click', () => {
  const button = byId('grant-site-access');
  return requestSupportedPermissions(byId('host-access-status'), button);
});

byId('global-preference').addEventListener('change', (event) => setGlobal(event.currentTarget.checked).catch((error) => console.error(error)));
byId('global-toggle').addEventListener('click', () => setGlobal(!state?.globalEnabled).catch((error) => console.error(error)));


byId('install-code-reveal').addEventListener('click', () => revealInstallCode());
byId('install-code-copy').addEventListener('click', () => copyInstallCode());
byId('backup-export').addEventListener('click', () => exportLocalCacheProfile());
byId('backup-file').addEventListener('change', (event) => {
  selectBackupFile(event.currentTarget.files?.[0] ?? null);
  if (selectedBackupFile) byId('backup-feedback').textContent = 'The selected file will be inspected and its backup type will be identified before any restore is attempted.';
});
byId('backup-restore').addEventListener('click', () => restoreLocalCacheProfile());

byId('learning-add-current').addEventListener('click', async () => {
  if (!state?.currentSite || sourceTabId === null || !state.clickObservationEnabled) return;
  const button = byId('learning-add-current');
  button.disabled = true;
  try {
    const result = await sendMessage({ type: COMMANDS.LEARNING_SET_SITE, hostname: state.currentSite, enabled: true });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not enroll this website.');
    byId('learning-feedback').textContent = `${state.currentSite} enrolled. Collection remains limited to eligible ordinary websites and granted permissions.`;
    await refreshLearning();
  } catch (error) {
    byId('learning-feedback').textContent = error.message;
    button.disabled = false;
  }
});
byId('learning-report-ad').addEventListener('click', async () => {
  const button = byId('learning-report-ad');
  button.disabled = true;
  try {
    const result = await sendMessage({ type: COMMANDS.LEARNING_REPORT_AD, hostname: state?.currentSite, sourceTabId });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not save the advertisement report.');
    byId('learning-intelligence-feedback').textContent = 'Your report was saved locally as an advertisement candidate.';
    await refreshLearning();
  } catch (error) {
    byId('learning-intelligence-feedback').textContent = error.message;
    button.disabled = false;
  }
});

byId('learning-clear').addEventListener('click', async () => {
  if (!window.confirm('Clear all enrolled websites and all locally stored learning observations? This cannot be undone.')) return;
  const button = byId('learning-clear');
  button.disabled = true;
  try {
    const result = await sendMessage({ type: COMMANDS.LEARNING_CLEAR });
    if (!result?.ok) throw new Error(result?.error ?? 'Could not clear learning data.');
    byId('learning-feedback').textContent = 'All learning observations and enrolled sites were cleared. Permission-derived learning and eligible-site enrollment remain ready for future visits.';
    await refreshLearning();
  } catch (error) {
    byId('learning-feedback').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

document.addEventListener('localcache-open-settings', () => showView('settings'));
byId('filter-source-add').addEventListener('click', () => addFilterSource());
byId('matched-rules-check').addEventListener('click', () => checkMatchedRules());

refresh().catch((error) => {
  byId('current-host').textContent = 'Could not read state';
  byId('current-site-description').textContent = error.message;
  console.error(error);
});
