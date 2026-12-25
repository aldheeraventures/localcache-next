import { browserApi } from '../platform/browser-api.js';
import { StateStore } from '../core/state-store.js';
import { SerialTaskQueue } from '../core/serial-task-queue.js';
import { ClickIntentRegistry } from '../protection/click-intent.js';
import { getProtectionEngineStatus, syncProtectionRules, getProtectedSiteDomains, isValidProtectionHostname } from '../protection/ruleset-manager.js';
import { FilterSourceStore, validateFilterMetadataUrl } from '../protection/filter-source-store.js';
import { fetchAndPrepareFilterSource, getFilterSourcePermissionPattern, getMatchedRuleDiagnostics, loadBuiltInRuleCatalog, applyFilterSourceUpdatePolicy, syncFilterSourceRules } from '../protection/filter-source-manager.js';
import { COMMANDS, APP_NAME, DUPLICATE_POPUP_REVIEW_DELAY_MS, FILTER_UPDATE_INTERVAL_DAYS, FILTER_UPDATE_ALARM_NAME, MAX_POPUP_DOMAIN_RULES, MAX_PROTECTED_SITES } from '../shared/constants.js';
import { calculateFailureRetryAt, calculateNextUpdateAt, getNextFilterUpdateTime, getScheduledDueSources, isEligibleForAutomaticUpdate, normalizeUpdateIntervalDays } from '../protection/filter-update-scheduler.js';
import { validateMessage } from '../shared/message-schema.js';
import { SITE_HOST_PATTERNS, syncClickObserverRegistration, syncDownloadClickObserverRegistration, syncSiteInsightsObserverRegistration } from '../platform/content-script-lifecycle.js';
import { isExtensionUiSender } from '../platform/sender-policy.js';
import { createDashboardLaunchOptions } from '../platform/dashboard-launch.js';
import { decidePopupAction } from '../protection/popup-policy.js';
import { PopupTargetRegistry } from '../protection/popup-targets.js';
import { attachNavigationEventListeners, detachNavigationEventListeners } from '../platform/navigation-events.js';
import { createBackupEnvelope, prepareFilterSourcesForRestore, validateBackupEnvelope } from '../core/backup.js';
import { InstallIdentityStore } from '../core/install-identity.js';
import { SiteInsightsStore, summarizeSiteInsights, isEligibleSiteInsightsHostname } from '../core/site-insights-store.js';
import { SiteCustomCssStore, validateSiteCustomCss } from '../core/site-custom-css-store.js';
import { DownloadCoordinator } from './download-coordinator.js';
import { LearningStore, LEARNING_KEY, createDefaultLearningState, localDayKey, shouldExcludeLearningUrl, isSensitiveLearningHostname } from '../core/learning-store.js';
import { getAutoEnrollmentHostname } from '../core/learning-auto-enrollment.js';
import { createEncryptedBackupEnvelope, decryptEncryptedBackupEnvelope, ENCRYPTED_BACKUP_FORMAT } from '../core/install-code.js';
import { createStartupReconciler } from '../core/startup-reconciler.js';

const store = new StateStore(browserApi.storage.local);
const filterSourceStore = new FilterSourceStore(browserApi.storage.local);
const installIdentity = new InstallIdentityStore({ storageArea: browserApi.storage.local });
const downloadCoordinator = new DownloadCoordinator({ api: browserApi, installIdentity });
const learningStore = new LearningStore(browserApi.storage.local, { getInstallCode: () => installIdentity.getOrCreate() });
const siteInsightsStore = new SiteInsightsStore(browserApi.storage.local);
const siteCustomCssStore = new SiteCustomCssStore(browserApi.storage.local);
const learningNavigationDedup = new Map();
const learningAdHintDedup = new Map();
const clickIntents = new ClickIntentRegistry();
const popupTargets = new PopupTargetRegistry();
const CONTENT_SCRIPT_COMMANDS = new Set([
  COMMANDS.RECORD_CLICK_INTENT, COMMANDS.LEARNING_OBSERVER_STATUS, COMMANDS.LEARNING_RECORD_AD_HINT,
  COMMANDS.DOWNLOAD_RECORD_CLICK, COMMANDS.DOWNLOAD_OBSERVER_STATUS, COMMANDS.SITE_INSIGHTS_RECORD
]);
let siteObservationEnabled = false;
let siteInsightsObserverEnabled = false;
const networkMutationQueue = new SerialTaskQueue();
let builtInRuleCatalogPromise = null;
let duplicatePopupReviewTimer = null;
const popupSessionStats = { observed: 0, blocked: 0, duplicateClosed: 0 };

function isWebTab(tab) {
  return Boolean(safeHostname(tab?.url));
}

async function getStateForTab(tab) {
  const state = await store.read();
  const hostname = safeHostname(tab?.url);
  const siteEnabled = hostname ? state.siteOverrides[hostname] !== false : true;
  const hasHostAccess = await browserApi.permissions.contains({ origins: [...SITE_HOST_PATTERNS] });
  const hasNavigationAccess = await browserApi.permissions.contains({ permissions: ['webNavigation'] });
  const manifest = browserApi.runtime.getManifest();
  const optionalPermissions = (manifest.optional_permissions ?? []).filter((permission) => !/^(https?|file):\/\//i.test(permission));
  const permissionValues = await Promise.all(optionalPermissions.map(async (permission) => [
    permission, await browserApi.permissions.contains({ permissions: [permission] })
  ]));
  const permissions = Object.fromEntries(permissionValues);
  if ((manifest.optional_host_permissions ?? []).length) {
    permissions.websiteAccess = await browserApi.permissions.contains({ origins: manifest.optional_host_permissions });
  }
  const registeredScripts = typeof browserApi.scripting?.getRegisteredContentScripts === 'function'
    ? await browserApi.scripting.getRegisteredContentScripts({ ids: ['localcache-next-click-observer'] }) : [];
  const observerRegistered = registeredScripts.some((script) => script.id === 'localcache-next-click-observer');
  return {
    ...state,
    hasHostAccess,
    hasNavigationAccess,
    permissions,
    clickObservationEnabled: hasHostAccess && hasNavigationAccess && observerRegistered,
    siteInsightsEnabled: siteInsightsObserverEnabled,
    currentSite: hostname,
    currentSiteProtected: hostname ? getProtectedSiteDomains(state).some((domain) => hostname === domain || hostname.endsWith(`.${domain}`)) : false,
    currentSiteEnabled: state.globalEnabled && siteEnabled,
    currentSitePaused: hostname ? state.siteOverrides[hostname] === false : false,
    protection: await getProtectionEngineStatus(browserApi, state),
    popupProtection: {
      supported: typeof browserApi.webNavigation?.onCreatedNavigationTarget?.addListener === 'function'
        && typeof browserApi.tabs?.remove === 'function',
      hasNavigationAccess,
      listenerAttached: navigationListenersAttached,
      finalCommitRecheck: typeof browserApi.webNavigation?.onCommitted?.addListener === 'function',
      globalEnabled: state.globalEnabled,
      mode: state.preferences.popupProtectionMode,
      blockedDomainCount: state.preferences.popupBlockedDomains.length,
      allowedDomainCount: state.preferences.popupAllowedDomains.length,
      duplicateProtectionReady: hasHostAccess && hasNavigationAccess && observerRegistered,
      session: { ...popupSessionStats }
    },
    developmentNotice: 'Packaged protection categories are active by default. Popup enforcement closes only explicit blocklist destinations or confirmed exact same-click duplicate targets.'
  };
}

function safeHostname(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return ['http:', 'https:'].includes(url.protocol) ? url.hostname : null;
  } catch {
    return null;
  }
}

async function getSiteCustomCssTarget(message, sender) {
  if (!Number.isInteger(sender?.tab?.id) || sender.tab.openerTabId !== message.sourceTabId) {
    throw new Error('Open Website Health from the LocalCache toolbar on the website you want to style.');
  }
  const tab = await browserApi.tabs.get(message.sourceTabId);
  const hostname = safeHostname(tab?.url);
  if (!isWebTab(tab) || tab.incognito !== false || !hostname || hostname !== message.hostname
    || !isEligibleSiteInsightsHostname(hostname) || shouldExcludeLearningUrl(tab.url)) {
    throw new Error('Custom CSS is available only for the current eligible public website. Refresh the dashboard if the website changed.');
  }
  const state = await store.read();
  if (!state.globalEnabled || state.siteOverrides[hostname] === false) {
    throw new Error('Enable LocalCache and resume this website before applying custom CSS.');
  }
  const hasHostAccess = await browserApi.permissions.contains({ origins: [...SITE_HOST_PATTERNS] });
  if (!hasHostAccess) throw new Error('Grant HTTP/HTTPS website access before using custom CSS.');
  return { tab, hostname };
}

async function sendSiteCustomCssToTab(tabId, type, css = '') {
  try {
    if (typeof browserApi.scripting?.executeScript === 'function') {
      await browserApi.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['src/content/site-custom-css-observer.js'] });
    }
    await browserApi.tabs.sendMessage(tabId, { type, css }, { frameId: 0 });
    return true;
  } catch {
    return false;
  }
}


async function handleMessage(message, sender) {
  const validation = validateMessage(message);
  if (!validation.ok) return { ok: false, error: validation.error };

  if (!CONTENT_SCRIPT_COMMANDS.has(message.type) && !isExtensionUiSender(sender, browserApi.runtime)) {
    return { ok: false, error: 'This command is available only to LocalCache extension pages.' };
  }

  switch (message.type) {
    case COMMANDS.GET_STATE: {
      let tab = null;
      if (Number.isSafeInteger(message.sourceTabId) && message.sourceTabId >= 0) {
        try {
          const candidate = await browserApi.tabs.get(message.sourceTabId);
          if (isWebTab(candidate)) tab = candidate;
        } catch {
          // The originating page may have been closed; fall back without failing the dashboard.
        }
      }
      if (!tab && isWebTab(sender?.tab)) tab = sender.tab;
      if (!tab && Number.isInteger(sender?.tab?.openerTabId)) {
        try {
          const opener = await browserApi.tabs.get(sender.tab.openerTabId);
          if (isWebTab(opener)) tab = opener;
        } catch { /* The opener may have been closed. */ }
      }
      if (!tab) {
        const [activeTab] = await browserApi.tabs.query({ active: true, lastFocusedWindow: true });
        if (isWebTab(activeTab)) tab = activeTab;
      }
      return { ok: true, state: await getStateForTab(tab) };
    }
    case COMMANDS.BACKUP_EXPORT: {
      const state = await store.read();
      const filterSources = await filterSourceStore.read();
      const installCode = await installIdentity.getOrCreate();
      const learning = await learningStore.read({ installCode });
      const plaintextBackup = createBackupEnvelope({ state, filterSources, learning });
      const backup = await createEncryptedBackupEnvelope(plaintextBackup, installCode);
      return {
        ok: true,
        backup,
        summary: { protectedSites: state.protectedSites.length, filterSources: filterSources.sources.length, learningSites: learning.sites.length }
      };
    }
    case COMMANDS.BACKUP_IMPORT: {
      if (message.backup?.format === ENCRYPTED_BACKUP_FORMAT) {
        const installCode = message.installCode?.trim() || await installIdentity.getOrCreate();
        const plaintextBackup = await decryptEncryptedBackupEnvelope(message.backup, installCode);
        const backup = validateBackupEnvelope(plaintextBackup);
        return await restoreBackupProfile(backup, { installCode });
      }
      // v0.5.1 JSON backups remain importable, but they are not protected by an Install Code.
      const backup = validateBackupEnvelope(message.backup);
      return await restoreBackupProfile(backup);
    }
    case COMMANDS.INSTALL_IDENTITY_GET: {
      const installCode = await installIdentity.getOrCreate();
      return { ok: true, installCode };
    }
    case COMMANDS.LEARNING_GET_STATE: {
      const learning = await learningStore.runDailyMaintenance();
      return { ok: true, learning };
    }
    case COMMANDS.LEARNING_SET_SITE: {
      const learning = await learningStore.setSiteEnabled(message.hostname, message.enabled);
      return { ok: true, learning };
    }
    case COMMANDS.LEARNING_REMOVE_SITE: {
      const learning = await learningStore.removeSite(message.hostname);
      return { ok: true, learning };
    }
    case COMMANDS.LEARNING_CLEAR: {
      const learning = await learningStore.clear();
      return { ok: true, learning };
    }
    case COMMANDS.LEARNING_OBSERVER_STATUS: {
      if (!Number.isInteger(sender?.tab?.id) || sender.tab.incognito !== false || sender.frameId !== 0
        || !await ensureSiteObservationEnabled() || shouldExcludeLearningUrl(sender.url ?? sender.tab.url)) {
        return { ok: true, enabled: false };
      }
      const hostname = safeHostname(sender.url ?? sender.tab.url);
      if (!hostname) return { ok: true, enabled: false };
      const learning = await learningStore.read();
      const site = learning.sites.find((item) => item.hostname === hostname && item.enabled);
      return { ok: true, enabled: Boolean(learning.enabled && site) };
    }
    case COMMANDS.LEARNING_RECORD_AD_HINT: {
      if (!Number.isInteger(sender?.tab?.id) || sender.tab.incognito !== false || sender.frameId !== 0
        || !await ensureSiteObservationEnabled() || shouldExcludeLearningUrl(sender.url ?? sender.tab.url)) {
        return { ok: false, ignored: true };
      }
      const hostname = safeHostname(sender.url ?? sender.tab.url);
      if (!hostname) return { ok: false, ignored: true };
      const current = await learningStore.read();
      if (!current.enabled || !current.sites.some((site) => site.hostname === hostname && site.enabled)) {
        return { ok: false, ignored: true };
      }
      const dedupKey = `${sender.tab.id}:${hostname}:${message.kind}`;
      const timestamp = Date.now();
      if (timestamp - (learningAdHintDedup.get(dedupKey) ?? 0) < 60_000) return { ok: true, deduplicated: true };
      learningAdHintDedup.set(dedupKey, timestamp);
      for (const [key, seenAt] of learningAdHintDedup) {
        if (timestamp - seenAt > 5 * 60_000) learningAdHintDedup.delete(key);
      }
      while (learningAdHintDedup.size > 512) learningAdHintDedup.delete(learningAdHintDedup.keys().next().value);
      const recorded = await learningStore.recordAdHint({ hostname, kind: message.kind, day: localDayKey(new Date(timestamp)) });
      return { ok: recorded };
    }
    case COMMANDS.LEARNING_REPORT_AD: {
      if (!Number.isInteger(sender?.tab?.id) || sender.tab.openerTabId !== message.sourceTabId) {
        return { ok: false, error: 'Open the Learning dashboard from the website where the advertisement is visible.' };
      }
      const sourceTab = await browserApi.tabs.get(message.sourceTabId);
      if (!sourceTab || sourceTab.incognito !== false || safeHostname(sourceTab.url) !== message.hostname
        || shouldExcludeLearningUrl(sourceTab.url)) {
        return { ok: false, error: 'Only an enrolled, ordinary website tab can submit this report.' };
      }
      const learning = await learningStore.read();
      if (!learning.enabled || !learning.sites.some((site) => site.hostname === message.hostname && site.enabled)) {
        return { ok: false, error: 'Enable learning and enroll this exact website before reporting an advertisement.' };
      }
      const recorded = await learningStore.recordAdHint({ hostname: message.hostname, kind: 'user-reported-ad', day: localDayKey() });
      return { ok: recorded };
    }
    case COMMANDS.LEARNING_SIGNAL_FEEDBACK: {
      const learning = await learningStore.setSignalFeedback(message);
      return { ok: true, learning };
    }
    case COMMANDS.GET_ACTIVITY: {
      const state = await store.read();
      return { ok: true, activity: state.activity };
    }
    case COMMANDS.SET_POPUP_MODE: {
      if (message.mode !== 'off') {
        const hasNavigationAccess = await browserApi.permissions.contains({ permissions: ['webNavigation'] });
        if (!hasNavigationAccess) {
          return { ok: false, permissionRequired: true, error: 'Use the single LocalCache permission setup in Settings, or grant webNavigation in your browser extension settings.' };
        }
        if (typeof browserApi.webNavigation?.onCreatedNavigationTarget?.addListener !== 'function'
          || typeof browserApi.tabs?.remove !== 'function') {
          return { ok: false, error: 'This browser does not expose the required popup navigation and tab-removal APIs.' };
        }
      }
      const state = await store.update((draft) => {
        draft.preferences.popupProtectionMode = message.mode;
        return draft;
      });
      await synchronizeNavigationListeners();
      await store.appendActivity({ kind: 'popup-protection', message: `Popup protection mode set to ${message.mode}.` });
      return { ok: true, state, popupProtection: await getPopupProtectionStatus(state) };
    }
    case COMMANDS.SET_POPUP_DOMAIN_RULE: {
      const key = message.list === 'blocked' ? 'popupBlockedDomains' : 'popupAllowedDomains';
      const state = await store.update((draft) => {
        const list = draft.preferences[key];
        if (message.enabled) {
          if (!list.includes(message.hostname)) {
            if (list.length >= MAX_POPUP_DOMAIN_RULES) throw new Error(`You can save up to ${MAX_POPUP_DOMAIN_RULES} popup domains in each list.`);
            list.push(message.hostname);
            list.sort((a, b) => a.localeCompare(b));
          }
        } else {
          draft.preferences[key] = list.filter((hostname) => hostname !== message.hostname);
        }
        return draft;
      });
      await store.appendActivity({ kind: 'popup-rule', hostname: message.hostname, message: `${message.hostname} ${message.enabled ? 'added to' : 'removed from'} the popup ${message.list} list.` });
      return { ok: true, state, popupProtection: await getPopupProtectionStatus(state) };
    }
    case COMMANDS.SET_GLOBAL_ENABLED: {
      const state = await updateSettingsAndSyncProtection(
        (draft) => { draft.globalEnabled = message.enabled; return draft; },
        (draft, previous) => { draft.globalEnabled = previous.globalEnabled; return draft; }
      );
      await synchronizeSiteAccess();
      await store.appendActivity({ kind: 'setting', message: `Global state set to ${message.enabled ? 'on' : 'off'}.` });
      return { ok: true, state, protection: await getProtectionEngineStatus(browserApi, state) };
    }
    case COMMANDS.SET_SITE_ENABLED: {
      const hostname = message.hostname.toLowerCase();
      const state = await updateSettingsAndSyncProtection(
        (draft) => {
          if (message.enabled) delete draft.siteOverrides[hostname];
          else draft.siteOverrides[hostname] = false;
          return draft;
        },
        (draft, previous) => {
          if (previous.siteOverrides[hostname] === false) draft.siteOverrides[hostname] = false;
          else delete draft.siteOverrides[hostname];
          return draft;
        }
      );
      await store.appendActivity({ kind: 'site-setting', hostname, message: message.enabled ? `LocalCache resumed for ${hostname}.` : `LocalCache paused for ${hostname}.` });
      return { ok: true, state, protection: await getProtectionEngineStatus(browserApi, state) };
    }
    case COMMANDS.SET_PROTECTION_SCOPE: {
      const state = await updateSettingsAndSyncProtection(
        (draft) => { draft.preferences.protectionScope = message.scope; return draft; },
        (draft, previous) => { draft.preferences.protectionScope = previous.preferences.protectionScope; return draft; }
      );
      await store.appendActivity({ kind: 'protection', message: `Protection scope changed to ${message.scope === 'all-sites' ? 'all websites' : 'selected websites'}.` });
      return { ok: true, state, protection: await getProtectionEngineStatus(browserApi, state) };
    }
    case COMMANDS.SET_PROTECTED_SITE: {
      if (!Number.isInteger(sender?.tab?.id) || sender.tab.openerTabId !== message.sourceTabId) {
        return { ok: false, error: 'Open the dashboard from the LocalCache toolbar on the website you want to protect.' };
      }
      const tab = await browserApi.tabs.get(message.sourceTabId);
      const hostname = safeHostname(tab?.url);
      if (!hostname) return { ok: false, error: 'Only ordinary HTTP or HTTPS websites can be added to protection.' };
      const state = await updateSettingsAndSyncProtection(
        (draft) => {
          if (!draft.protectedSites.includes(hostname) && draft.protectedSites.length >= MAX_PROTECTED_SITES) {
            throw new Error(`You can protect up to ${MAX_PROTECTED_SITES} websites in this preview.`);
          }
          if (!draft.protectedSites.includes(hostname)) draft.protectedSites.push(hostname);
          draft.protectedSites.sort();
          return draft;
        },
        (draft, previous) => { draft.protectedSites = previous.protectedSites; return draft; }
      );
      await store.appendActivity({ kind: 'protection-site', hostname, message: `Added ${hostname} to protected websites.` });
      return { ok: true, state, protection: await getProtectionEngineStatus(browserApi, state) };
    }
    case COMMANDS.REMOVE_PROTECTED_SITE: {
      const hostname = message.hostname.toLowerCase();
      const state = await updateSettingsAndSyncProtection(
        (draft) => { draft.protectedSites = draft.protectedSites.filter((site) => site !== hostname); return draft; },
        (draft, previous) => { draft.protectedSites = previous.protectedSites; return draft; }
      );
      await store.appendActivity({ kind: 'protection-site', hostname, message: `Removed ${hostname} from protected websites.` });
      return { ok: true, state, protection: await getProtectionEngineStatus(browserApi, state) };
    }
    case COMMANDS.SYNC_SITE_ACCESS: {
      const result = await synchronizeSiteAccess();
      return { ok: true, ...result };
    }
    case COMMANDS.FILTER_GET_SOURCES: {
      const sourceState = await filterSourceStore.read();
      const current = typeof browserApi.declarativeNetRequest?.getDynamicRules === 'function'
        ? await browserApi.declarativeNetRequest.getDynamicRules() : [];
      const managed = new Set(current.map((rule) => rule.id));
      const engineState = await store.read();
      const activeProtection = await getProtectionEngineStatus(browserApi, engineState);
      const adsActive = activeProtection.supported === true && activeProtection.scopeSupported !== false
        && engineState.globalEnabled && engineState.preferences.adAndTrackerProtection
        && (activeProtection.protectionScope === 'all-sites' || activeProtection.protectedSiteCount > 0);
      return { ok: true, sources: sourceState.sources.map((source) => ({
        id: source.id, slot: source.slot, url: source.url, name: source.name, enabled: source.enabled,
        publisher: source.publisher, publisherUrl: source.publisherUrl, license: source.license, licenseUrl: source.licenseUrl,
        reviewStatus: source.reviewStatus, reviewedAt: source.reviewedAt, domainPreview: source.domainPreview,
        domainCount: source.domainCount, ruleCount: source.rules.length,
        activeRuleCount: adsActive && source.enabled ? source.rules.filter((rule) => managed.has(rule.id)).length : 0,
        unsupportedLineCount: source.unsupportedLineCount, exceptionLineCount: source.exceptionLineCount, ignoredLineCount: source.ignoredLineCount,
        lastCheckedAt: source.lastCheckedAt, lastUpdatedAt: source.lastUpdatedAt, lastError: source.lastError,
        autoUpdate: source.autoUpdate, updateIntervalDays: source.updateIntervalDays, nextUpdateAt: source.nextUpdateAt,
        lastAutoUpdateAt: source.lastAutoUpdateAt, updateFailureCount: source.updateFailureCount
      })) };
    }
    case COMMANDS.FILTER_SET_SOURCE_SCHEDULE: {
      const hasAlarmPermission = await browserApi.permissions.contains({ permissions: ['alarms'] });
      if (message.autoUpdate && !hasAlarmPermission) {
        return { ok: false, permissionRequired: true, error: 'Grant the optional alarms permission from this control before enabling automatic updates.' };
      }
      const sourceState = await queueFilterSourceMutation(async (previous) => {
        const existing = previous.sources.find((item) => item.id === message.id);
        if (!existing) throw new Error('Filter source not found.');
        if (message.autoUpdate && (!existing.enabled || existing.reviewStatus !== 'reviewed-by-user')) {
          throw new Error('Enable and mark this filter source as reviewed by you before scheduling updates.');
        }
        const intervalDays = normalizeUpdateIntervalDays(message.intervalDays);
        const sources = previous.sources.map((item) => item.id === message.id ? {
          ...item,
          autoUpdate: message.autoUpdate,
          updateIntervalDays: intervalDays,
          nextUpdateAt: message.autoUpdate ? calculateNextUpdateAt(intervalDays) : null,
          updateFailureCount: 0,
          lastError: message.autoUpdate ? null : item.lastError
        } : item);
        return { ...previous, sources };
      });
      await reconcileFilterUpdateAlarm();
      const source = sourceState.sources.find((item) => item.id === message.id);
      await store.appendActivity({ kind: 'filter-source', message: `${source.name} automatic updates ${source.autoUpdate ? `enabled every ${source.updateIntervalDays} days` : 'disabled'}.` });
      return { ok: true, source: summarizeFilterSource(source) };
    }
    case COMMANDS.FILTER_ADD_SOURCE: {
      const pattern = getFilterSourcePermissionPattern(message.url);
      if (!await browserApi.permissions.contains({ origins: [pattern] })) {
        return { ok: false, permissionRequired: true, permissionPattern: pattern, error: `Grant access to ${new URL(message.url).hostname} before fetching this filter source.` };
      }
      const sourceState = await queueFilterSourceMutation(async (previous) => {
        if (previous.sources.some((item) => item.url === new URL(message.url).toString())) throw new Error('This filter source is already added.');
        if (previous.sources.length >= 8) throw new Error('LocalCache supports up to 8 filter sources in this preview.');
        const usedSlots = new Set(previous.sources.map((item) => item.slot));
        const slot = Array.from({ length: 8 }, (_, index) => index).find((value) => !usedSlots.has(value));
        if (slot === undefined) throw new Error('No filter-source slot is available.');
        const prepared = await fetchAndPrepareFilterSource({ url: message.url, name: message.name, details: message.details, slot });
        return { ...previous, sources: [...previous.sources, prepared] };
      });
      const source = sourceState.sources.at(-1);
      await store.appendActivity({ kind: 'filter-source', message: `Added filter source ${source.name}; it is disabled until explicitly enabled.` });
      return { ok: true, source: summarizeFilterSource(source) };
    }
    case COMMANDS.FILTER_UPDATE_SOURCE: {
      const sourceState = await performFilterSourceUpdate(message.id, { automatic: false });
      await reconcileFilterUpdateAlarm();
      const source = sourceState.sources.find((item) => item.id === message.id);
      await store.appendActivity({ kind: 'filter-source', message: `Checked filter source ${source.name}.` });
      return { ok: true, source: summarizeFilterSource(source) };
    }
    case COMMANDS.FILTER_SET_SOURCE_ENABLED: {
      const source = await queueFilterSourceMutation(async (previous) => {
        const existing = previous.sources.find((item) => item.id === message.id);
        if (!existing) throw new Error('Filter source not found.');
        const sources = previous.sources.map((item) => item.id === message.id ? { ...item, enabled: message.enabled, ...(message.enabled ? { lastError: null } : { autoUpdate: false, nextUpdateAt: null }) } : item);
        return { ...previous, sources };
      });
      const changed = source.sources.find((item) => item.id === message.id);
      await reconcileFilterUpdateAlarm();
      await store.appendActivity({ kind: 'filter-source', message: `Filter source ${changed.name} ${message.enabled ? 'enabled' : 'disabled'}.` });
      return { ok: true, source: summarizeFilterSource(changed) };
    }
    case COMMANDS.FILTER_SET_SOURCE_REVIEWED: {
      const source = await queueFilterSourceMutation(async (previous) => {
        const existing = previous.sources.find((item) => item.id === message.id);
        if (!existing) throw new Error('Filter source not found.');
        const sources = previous.sources.map((item) => item.id === message.id
          ? { ...item, reviewStatus: message.reviewed ? 'reviewed-by-user' : 'unreviewed', reviewedAt: message.reviewed ? new Date().toISOString() : null, ...(message.reviewed ? {} : { autoUpdate: false, nextUpdateAt: null }) }
          : item);
        return { ...previous, sources };
      });
      const changed = source.sources.find((item) => item.id === message.id);
      await reconcileFilterUpdateAlarm();
      await store.appendActivity({ kind: 'filter-source', message: `${changed.name} review status set to ${message.reviewed ? 'reviewed by user' : 'not reviewed'}.` });
      return { ok: true, source: summarizeFilterSource(changed) };
    }
    case COMMANDS.FILTER_UPDATE_SOURCE_DETAILS: {
      const source = await queueFilterSourceMutation(async (previous) => {
        const existing = previous.sources.find((item) => item.id === message.id);
        if (!existing) throw new Error('Filter source not found.');
        // Editing publisher/license attribution invalidates the prior user review.
        const sources = previous.sources.map((item) => item.id === message.id ? {
          ...item,
          publisher: String(message.details.publisher ?? '').trim(),
          publisherUrl: validateFilterMetadataUrl(message.details.publisherUrl ?? '', 'Publisher URL'),
          license: String(message.details.license ?? '').trim(),
          licenseUrl: validateFilterMetadataUrl(message.details.licenseUrl ?? '', 'License URL'),
          reviewStatus: 'unreviewed', reviewedAt: null, autoUpdate: false, nextUpdateAt: null
        } : item);
        return { ...previous, sources };
      });
      const changed = source.sources.find((item) => item.id === message.id);
      await reconcileFilterUpdateAlarm();
      await store.appendActivity({ kind: 'filter-source', message: `Updated attribution details for ${changed.name}; review reset.` });
      return { ok: true, source: summarizeFilterSource(changed) };
    }
    case COMMANDS.FILTER_REMOVE_SOURCE: {
      await queueFilterSourceMutation(async (previous) => {
        const sources = previous.sources.filter((item) => item.id !== message.id);
        if (sources.length === previous.sources.length) throw new Error('Filter source not found.');
        return { ...previous, sources };
      });
      await reconcileFilterUpdateAlarm();
      await store.appendActivity({ kind: 'filter-source', message: 'Removed a filter source and its managed rules.' });
      return { ok: true };
    }
    case COMMANDS.PROTECTION_GET_MATCHED_RULES: {
      if (!Number.isInteger(sender?.tab?.id) || sender.tab.openerTabId !== message.sourceTabId) {
        return { ok: false, error: 'For privacy, open the dashboard from the LocalCache toolbar on the website you want to inspect.' };
      }
      const tab = await browserApi.tabs.get(message.sourceTabId);
      if (!isWebTab(tab)) return { ok: false, error: 'Only ordinary HTTP or HTTPS website tabs can be inspected.' };
      const sources = await filterSourceStore.read();
      try {
        builtInRuleCatalogPromise ??= loadBuiltInRuleCatalog(browserApi.runtime);
        const builtInRules = await builtInRuleCatalogPromise;
        const matches = await getMatchedRuleDiagnostics(browserApi, message.sourceTabId, sources.sources, builtInRules);
        return { ok: true, matches };
      } catch (error) {
        return { ok: false, error: error?.message ?? 'Browser rule diagnostics are unavailable for this tab.' };
      }
    }
    case COMMANDS.DOWNLOAD_QUEUE_GET:
    case COMMANDS.DOWNLOAD_QUEUE_ADD:
    case COMMANDS.DOWNLOAD_QUEUE_REFRESH_URL:
    case COMMANDS.DOWNLOAD_QUEUE_PAUSE:
    case COMMANDS.DOWNLOAD_QUEUE_RESUME:
    case COMMANDS.DOWNLOAD_QUEUE_NATIVE_FALLBACK:
    case COMMANDS.DOWNLOAD_QUEUE_CANCEL:
    case COMMANDS.DOWNLOAD_QUEUE_SAVED: {
      return await downloadCoordinator.handleMessage(message, sender);
    }
    case COMMANDS.DOWNLOAD_RECORD_CLICK:
    case COMMANDS.DOWNLOAD_OBSERVER_STATUS:
      return await downloadCoordinator.handleMessage(message, sender);
    case COMMANDS.SITE_INSIGHTS_RECORD: {
      if (!siteInsightsObserverEnabled || !Number.isInteger(sender?.tab?.id) || sender.tab.incognito !== false || sender.frameId !== 0) {
        return { ok: false, ignored: true };
      }
      const pageUrl = sender.url ?? sender.tab.url;
      const hostname = safeHostname(sender.tab.url);
      if (!hostname || !isEligibleSiteInsightsHostname(hostname) || safeHostname(pageUrl) !== hostname
        || shouldExcludeLearningUrl(sender.tab.url) || shouldExcludeLearningUrl(pageUrl)) {
        return { ok: false, ignored: true };
      }
      const current = await store.read();
      if (!current.globalEnabled || current.siteOverrides[hostname] === false) return { ok: false, ignored: true };
      const next = await siteInsightsStore.record({ hostname, snapshot: message.snapshot });
      return { ok: true, siteCount: next.sites.length };
    }
    case COMMANDS.SITE_INSIGHTS_GET: {
      const insights = await siteInsightsStore.read();
      return { ok: true, sites: summarizeSiteInsights(insights) };
    }
    case COMMANDS.SITE_INSIGHTS_CLEAR: {
      await siteInsightsStore.clear();
      return { ok: true };
    }

    case COMMANDS.SITE_CSS_GET: {
      try {
        const { hostname } = await getSiteCustomCssTarget(message, sender);
        return { ok: true, hostname, css: await siteCustomCssStore.get(hostname) };
      } catch (error) {
        return { ok: false, error: error?.message ?? 'Could not load this website’s custom CSS.' };
      }
    }
    case COMMANDS.SITE_CSS_PREVIEW: {
      try {
        const { tab, hostname } = await getSiteCustomCssTarget(message, sender);
        const validated = validateSiteCustomCss(hostname, message.css);
        if (!validated.ok) return { ok: false, error: validated.error };
        const applied = await sendSiteCustomCssToTab(tab.id, 'site-css:preview', validated.css);
        return { ok: true, applied, needsReload: !applied, ruleCount: validated.ruleCount };
      } catch (error) {
        return { ok: false, error: error?.message ?? 'Could not preview custom CSS.' };
      }
    }
    case COMMANDS.SITE_CSS_SAVE: {
      try {
        const { tab, hostname } = await getSiteCustomCssTarget(message, sender);
        const saved = await siteCustomCssStore.set(hostname, message.css);
        const css = saved.sites.find((site) => site.hostname === hostname)?.css ?? '';
        const applied = await sendSiteCustomCssToTab(tab.id, 'site-css:apply', css);
        return { ok: true, applied, needsReload: !applied, css };
      } catch (error) {
        return { ok: false, error: error?.message ?? 'Could not save custom CSS.' };
      }
    }
    case COMMANDS.SITE_CSS_CLEAR: {
      try {
        const { tab, hostname } = await getSiteCustomCssTarget(message, sender);
        await siteCustomCssStore.remove(hostname);
        const applied = await sendSiteCustomCssToTab(tab.id, 'site-css:clear', '');
        return { ok: true, applied, needsReload: !applied };
      } catch (error) {
        return { ok: false, error: error?.message ?? 'Could not remove custom CSS.' };
      }
    }
    case COMMANDS.RECORD_CLICK_INTENT: {
      if (!await ensureSiteObservationEnabled()) {
        return { ok: false, error: 'Site observation permission is not active.' };
      }
      const tabId = sender?.tab?.id;
      if (!Number.isInteger(tabId)) return { ok: false, error: 'Click intent did not originate from a tab.' };
      const sourceUrl = sender?.tab?.incognito === false ? sender.tab.url : null;
      // Exclude the observation if either the top-level site or the clicked
      // frame looks sensitive. Persist only the top-level hostname.
      const frameUrl = sender?.url;
      const sourceIsSafe = sourceUrl && frameUrl
        && !shouldExcludeLearningUrl(sourceUrl) && !shouldExcludeLearningUrl(frameUrl);
      const sourceHostname = sourceIsSafe ? safeHostname(sourceUrl) : null;
      const accepted = clickIntents.recordIntent({
        tabId,
        frameId: sender?.frameId ?? 0,
        destination: message.intent.destination,
        // Use background receipt time, not a page-originated timestamp, for TTL decisions.
        timestamp: Date.now(),
        intentId: message.intent.id,
        sourceHostname
      });
      if (accepted) scheduleDuplicatePopupReview();
      await flushDuplicateWindowSignals();
      return { ok: accepted };
    }
    case COMMANDS.OPEN_DASHBOARD: {
      await openDashboardFromActiveTab();
      return { ok: true };
    }
    default:
      return { ok: false, error: 'Unsupported command.' };
  }
}

async function restoreBackupProfile(backup, { installCode = null } = {}) {
  return networkMutationQueue.run(async () => {
    const previousState = await store.read();
    const previousSources = await filterSourceStore.read();
    const previousInstallCode = await installIdentity.get();
    const nextLearningInstallCode = installCode ?? previousInstallCode ?? await installIdentity.getOrCreate();
    const priorLearningRecord = (await browserApi.storage.local.get(LEARNING_KEY))?.[LEARNING_KEY] ?? null;
    const previousLearning = priorLearningRecord
      ? await learningStore.read({ installCode: previousInstallCode ?? nextLearningInstallCode })
      : createDefaultLearningState();
    const schedulesToPause = backup.filterSources.sources.filter((source) => source.autoUpdate).length;
    // Permission grants are profile-specific; never resume scheduled fetches on
    // another browser profile without user review and a fresh permission grant.
    const restoredSources = prepareFilterSourcesForRestore(backup.filterSources);

    let nextState;
    let nextSources;
    try {
      nextState = await store.write(backup.state);
      nextSources = await filterSourceStore.write(restoredSources);
      await learningStore.write(backup.learning, { installCode: nextLearningInstallCode });
      await synchronizeAllNetworkRules(nextState);
      await reconcileFilterUpdateAlarm();
      nextState = await store.appendActivity({ kind: 'backup', message: 'LocalCache profile restored from a backup.' });
      if (installCode) await installIdentity.set(installCode);
    } catch (error) {
      // Restore the previous profile and its effective rules if any part of the
      // imported state fails to synchronize.
      await store.write(previousState).catch((rollbackError) => {
        console.error(`${APP_NAME}: settings rollback after backup restore failed`, rollbackError);
      });
      await filterSourceStore.write(previousSources).catch((rollbackError) => {
        console.error(`${APP_NAME}: filter-source rollback after backup restore failed`, rollbackError);
      });
      const learningRollback = priorLearningRecord
        ? learningStore.write(previousLearning, { installCode: previousInstallCode ?? nextLearningInstallCode })
        : browserApi.storage.local.remove(LEARNING_KEY);
      await learningRollback.catch((rollbackError) => {
        console.error(`${APP_NAME}: learning-data rollback after backup restore failed`, rollbackError);
      });
      await synchronizeAllNetworkRules(previousState).catch((rollbackError) => {
        console.error(`${APP_NAME}: network-rule rollback after backup restore failed`, rollbackError);
      });
      await reconcileFilterUpdateAlarm().catch((rollbackError) => {
        console.error(`${APP_NAME}: alarm rollback after backup restore failed`, rollbackError);
      });
      if (installCode || !previousInstallCode) {
        const identityRollback = previousInstallCode
          ? installIdentity.set(previousInstallCode)
          : installIdentity.clear();
        await identityRollback.catch((rollbackError) => {
          console.error(`${APP_NAME}: install identity rollback after backup restore failed`, rollbackError);
        });
      }
      throw new Error(`Backup restore was not completed; the previous profile was restored. ${error?.message ?? ''}`.trim());
    }

    return {
      ok: true,
      restored: {
        protectedSites: nextState.protectedSites.length,
        siteOverrides: Object.keys(nextState.siteOverrides).length,
        activityItems: nextState.activity.length,
        filterSources: nextSources.sources.length,
        learningSites: backup.learning.sites.length,
        automaticUpdatesPaused: schedulesToPause,
        encryptedIdentityImported: Boolean(installCode)
      }
    };
  });
}

function summarizeFilterSource(source) {
  return {
    id: source.id, name: source.name, url: source.url, enabled: source.enabled,
    publisher: source.publisher, publisherUrl: source.publisherUrl, license: source.license, licenseUrl: source.licenseUrl,
    reviewStatus: source.reviewStatus, reviewedAt: source.reviewedAt, domainPreview: source.domainPreview,
    domainCount: source.domainCount, ruleCount: source.rules.length,
    unsupportedLineCount: source.unsupportedLineCount, exceptionLineCount: source.exceptionLineCount, lastCheckedAt: source.lastCheckedAt,
    lastUpdatedAt: source.lastUpdatedAt, lastError: source.lastError, autoUpdate: source.autoUpdate,
    updateIntervalDays: source.updateIntervalDays, nextUpdateAt: source.nextUpdateAt,
    lastAutoUpdateAt: source.lastAutoUpdateAt, updateFailureCount: source.updateFailureCount
  };
}

async function queueFilterSourceMutation(mutator) {
  return networkMutationQueue.run(async () => {
    const previous = await filterSourceStore.read();
    const next = await mutator(structuredClone(previous));
    const written = await filterSourceStore.write(next);
    try {
      const state = await store.read();
      await syncFilterSourceRules(browserApi, state, written);
      return written;
    } catch (error) {
      await filterSourceStore.write(previous);
      await syncFilterSourceRules(browserApi, await store.read(), previous).catch((rollbackError) => {
        console.error(`${APP_NAME}: filter-source rollback failed`, rollbackError);
      });
      throw error;
    }
  });
}


async function recordFilterSourceUpdateError(sourceId, error, { automatic = false } = {}) {
  return networkMutationQueue.run(async () => {
    const previous = await filterSourceStore.read();
    const message = String(error?.message ?? 'Filter source update failed.').replace(/[\r\n\t]+/g, ' ').slice(0, 200);
    const now = Date.now();
    let found = false;
    const sources = previous.sources.map((source) => {
      if (source.id !== sourceId) return source;
      found = true;
      if (!automatic) return { ...source, lastCheckedAt: new Date(now).toISOString(), lastError: message || 'Filter source update failed.' };
      const failed = { ...source, updateFailureCount: Math.min(12, (source.updateFailureCount ?? 0) + 1) };
      return {
        ...failed,
        lastCheckedAt: new Date(now).toISOString(),
        lastError: message || 'Automatic filter-source update failed.',
        nextUpdateAt: failed.autoUpdate && failed.enabled && failed.reviewStatus === 'reviewed-by-user'
          ? calculateFailureRetryAt(failed, now) : null
      };
    });
    if (!found) return null;
    const written = await filterSourceStore.write({ ...previous, sources });
    if (automatic) await reconcileFilterUpdateAlarm();
    return written;
  });
}

async function performFilterSourceUpdate(sourceId, { automatic = false } = {}) {
  try {
    return await queueFilterSourceMutation(async (previous) => {
      const index = previous.sources.findIndex((item) => item.id === sourceId);
      if (index < 0) throw new Error('Filter source not found.');
      const existing = previous.sources[index];
      if (automatic && !isEligibleForAutomaticUpdate(existing)) return previous;
      const pattern = getFilterSourcePermissionPattern(existing.url);
      if (!await browserApi.permissions.contains({ origins: [pattern] })) {
        throw new Error(`Source permission for ${new URL(existing.url).hostname} is missing; automatic update did not request new access.`);
      }
      const fetched = await fetchAndPrepareFilterSource({ source: existing, slot: existing.slot });
      let updated = applyFilterSourceUpdatePolicy(existing, fetched);
      if (automatic) {
        const changed = existing.contentHash && updated.contentHash && existing.contentHash !== updated.contentHash;
        if (!changed && updated.enabled && updated.reviewStatus === 'reviewed-by-user' && updated.autoUpdate) {
          const now = Date.now();
          updated = {
            ...updated,
            lastAutoUpdateAt: new Date(now).toISOString(),
            updateFailureCount: 0,
            nextUpdateAt: calculateNextUpdateAt(updated.updateIntervalDays, now),
            lastError: null
          };
        } else {
          updated = { ...updated, autoUpdate: false, nextUpdateAt: null, lastAutoUpdateAt: new Date().toISOString(), updateFailureCount: 0 };
        }
      } else if (updated.autoUpdate && updated.enabled && updated.reviewStatus === 'reviewed-by-user') {
        updated = { ...updated, nextUpdateAt: calculateNextUpdateAt(updated.updateIntervalDays) };
      }
      const sources = [...previous.sources];
      sources[index] = updated;
      return { ...previous, sources };
    });
  } catch (error) {
    await recordFilterSourceUpdateError(sourceId, error, { automatic });
    throw error;
  }
}

async function runScheduledFilterUpdates() {
  if (!await browserApi.permissions.contains({ permissions: ['alarms'] })) return;
  const due = getScheduledDueSources((await filterSourceStore.read()).sources, Date.now());
  for (const source of due) {
    try {
      const updated = await performFilterSourceUpdate(source.id, { automatic: true });
      const result = updated.sources.find((item) => item.id === source.id);
      if (result?.enabled && result?.autoUpdate) {
        await store.appendActivity({ kind: 'filter-source', message: `Automatically checked ${result.name}; no review change was needed.` });
      } else {
        await store.appendActivity({ kind: 'filter-source', message: `${source.name} changed and was disabled pending review.` });
      }
    } catch (error) {
      console.warn(`${APP_NAME}: scheduled update failed for ${source.name}`, error);
    }
  }
  await reconcileFilterUpdateAlarm();
}

async function reconcileFilterUpdateAlarm() {
  const alarms = browserApi.alarms;
  if (!alarms?.create || !alarms?.clear || !alarms?.get) return { supported: false };
  const hasPermission = await browserApi.permissions.contains({ permissions: ['alarms'] });
  if (!hasPermission) {
    // A stale one-shot alarm must not remain after the user revokes the
    // optional permission. Clear only LocalCache's own named alarm.
    await alarms.clear(FILTER_UPDATE_ALARM_NAME).catch(() => {});
    return { supported: true, permissionRequired: true, scheduled: false };
  }
  const sources = (await filterSourceStore.read()).sources;
  const nextAt = getNextFilterUpdateTime(sources, Date.now());
  const existing = await alarms.get(FILTER_UPDATE_ALARM_NAME);
  if (nextAt === null) {
    if (existing) await alarms.clear(FILTER_UPDATE_ALARM_NAME);
    return { supported: true, scheduled: false };
  }
  if (!existing || Math.abs(existing.scheduledTime - nextAt) > 30_000) {
    await alarms.create(FILTER_UPDATE_ALARM_NAME, { when: nextAt });
  }
  return { supported: true, scheduled: true, nextAt };
}

async function disableScheduledUpdatesForMissingAlarmPermission() {
  await queueFilterSourceMutation(async (current) => {
    let changed = false;
    const sources = current.sources.map((source) => {
      if (!source.autoUpdate) return source;
      changed = true;
      return { ...source, autoUpdate: false, nextUpdateAt: null, lastError: 'Automatic updates were paused because the optional alarms permission was removed.' };
    });
    return changed ? { ...current, sources } : current;
  });
}



async function initializeFilterUpdateScheduler() {
  const hasPermission = await browserApi.permissions.contains({ permissions: ['alarms'] });
  if (!hasPermission) await disableScheduledUpdatesForMissingAlarmPermission();
  return reconcileFilterUpdateAlarm();
}

async function synchronizeAllNetworkRules(state) {
  let sourceState;
  try {
    sourceState = await filterSourceStore.read();
  } catch (error) {
    // If source metadata cannot be trusted, fail closed by reconciling the
    // source-owned dynamic range to empty rather than retaining unknown rules.
    console.error(`${APP_NAME}: filter-source state unavailable; clearing managed custom rules`, error);
    sourceState = { schemaVersion: 1, sources: [] };
  }
  let protection;
  let filterSources;
  const failures = [];
  try {
    protection = await syncProtectionRules(browserApi, state);
  } catch (error) {
    failures.push(error);
  }
  // Always reconcile the custom source range even when the built-in ruleset
  // operation fails. Both managers use disjoint dynamic-rule ID ranges.
  try {
    filterSources = await syncFilterSourceRules(browserApi, state, sourceState);
  } catch (error) {
    failures.push(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Built-in and custom protection synchronization both failed.');
  return { protection, filterSources };
}

function reconcileNetworkRules(reason) {
  return networkMutationQueue.run(async () => {
    const state = await store.read();
    try {
      return await synchronizeAllNetworkRules(state);
    } catch (error) {
      console.error(`${APP_NAME}: network rules reconciliation failed (${reason})`, error);
      throw error;
    }
  });
}

async function updateSettingsAndSyncProtection(mutator, rollbackMutator) {
  return networkMutationQueue.run(async () => {
    const previous = await store.read();
    const next = await store.update(mutator);
    try {
      await synchronizeAllNetworkRules(next);
      return next;
    } catch (error) {
      const restored = await store.update((draft) => rollbackMutator(draft, previous));
      await synchronizeAllNetworkRules(restored).catch((rollbackError) => {
        console.error(`${APP_NAME}: network protection rollback failed`, rollbackError);
      });
      throw error;
    }
  });
}

browserApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: error?.message ?? 'Unexpected error.' }));
  return true;
});

async function flushDuplicateWindowSignals() {
  const signals = clickIntents.drainWindowSignals();
  if (!signals.length) return;
  const settings = await store.read();
  const popupMode = settings.globalEnabled ? settings.preferences.popupProtectionMode : 'off';
  for (const signal of signals) {
    // Duplicate enforcement is deliberately narrower than observation: only
    // exact repeated destinations from one unambiguous trusted click qualify.
    if (popupMode === 'enforce' && settings.siteOverrides[signal.sourceHostname] !== false
      && Array.isArray(signal.duplicateTargetTabIds) && signal.duplicateTargetTabIds.length) {
      const decision = decidePopupAction({
        mode: popupMode,
        destinationUrl: signal.duplicateDestination,
        blockedDomains: settings.preferences.popupBlockedDomains,
        allowedDomains: settings.preferences.popupAllowedDomains,
        duplicateSameClick: true
      });
      if (decision.action === 'close') {
        for (const tabId of signal.duplicateTargetTabIds) {
          const candidate = clickIntents.getCandidate(tabId);
          if (!candidate || candidate.trusted) continue;
          try {
            await browserApi.tabs.remove(tabId);
            popupSessionStats.blocked += 1;
            popupSessionStats.duplicateClosed += 1;
            await store.appendActivity({
              kind: 'popup-blocked',
              hostname: decision.hostname,
              message: `Closed a duplicate popup to ${decision.hostname} opened by the same exact click.`
            });
            clickIntents.removeCandidate(tabId);
          } catch {
            // The tab may already have been closed by the user or the browser.
          }
        }
      }
    }

    try {
      if (!signal.sourceHostname || isSensitiveLearningHostname(signal.sourceHostname)) continue;
      const learning = await learningStore.read();
      if (!learning.enabled || !learning.sites.some((site) => site.hostname === signal.sourceHostname && site.enabled)) continue;
      await learningStore.recordWindowObservation({
        hostname: signal.sourceHostname,
        targetCount: signal.targetCount,
        day: localDayKey(new Date(signal.timestamp))
      });
    } catch (error) {
      console.error(`${APP_NAME}: local window-behaviour observation failed`, error);
    }
  }
}

function scheduleDuplicatePopupReview() {
  if (duplicatePopupReviewTimer !== null) clearTimeout(duplicatePopupReviewTimer);
  duplicatePopupReviewTimer = setTimeout(() => {
    duplicatePopupReviewTimer = null;
    flushDuplicateWindowSignals().catch((error) => console.error(`${APP_NAME}: duplicate popup review failed`, error));
  }, DUPLICATE_POPUP_REVIEW_DELAY_MS + 25);
}

async function getPopupProtectionStatus(state = null) {
  const current = state ?? await store.read();
  const hasNavigationAccess = await browserApi.permissions.contains({ permissions: ['webNavigation'] });
  return {  return {
    supported: typeof browserApi.webNavigation?.onCreatedNavigationTarget?.addListener === 'function'
      && typeof browserApi.tabs?.remove === 'function',
    hasNavigationAccess,
    listenerAttached: navigationListenersAttached,
    finalCommitRecheck: typeof browserApi.webNavigation?.onCommitted?.addListener === 'function',
    globalEnabled: current.globalEnabled,
    mode: current.preferences.popupProtectionMode,
    blockedDomainCount: current.preferences.popupBlockedDomains.length,
    allowedDomainCount: current.preferences.popupAllowedDomains.length,
    duplicateProtectionReady: await browserApi.permissions.contains({ origins: [...SITE_HOST_PATTERNS] })
      && hasNavigationAccess && siteObservationEnabled,
    session: { ...popupSessionStats }
  };
}


browserApi.tabs.onCreated.addListener((tab) => {
  if (!siteObservationEnabled) return;
  if (typeof tab.url === 'string' && tab.url.startsWith(browserApi.runtime.getURL(''))) return;
  if (typeof tab.pendingUrl === 'string' && tab.pendingUrl.startsWith(browserApi.runtime.getURL(''))) return;
  clickIntents.registerCandidate({
    tabId: tab.id,
    openerTabId: tab.openerTabId,
    initialUrl: tab.pendingUrl ?? tab.url,
    timestamp: Date.now()
  });
  scheduleDuplicatePopupReview();
  flushDuplicateWindowSignals().catch((error) => console.error(`${APP_NAME}: duplicate-window observation failed`, error));
});

// Optional webNavigation listeners are attempted synchronously at worker startup.
// If permission is absent the browser may reject registration; onAdded retries it.
async function onCreatedNavigationTarget(details) {
  const state = await store.read();
  popupTargets.add({ tabId: details.tabId, sourceTabId: details.sourceTabId, timestamp: Date.now() });
  const mode = state.globalEnabled ? state.preferences.popupProtectionMode : 'off';
  if (mode !== 'off') {
    const decision = decidePopupAction({
      mode,
      destinationUrl: details.url,
      blockedDomains: state.preferences.popupBlockedDomains,
      allowedDomains: state.preferences.popupAllowedDomains
    });
    if (decision.action === 'close') {
      try {
        await browserApi.tabs.remove(details.tabId);
        popupSessionStats.blocked += 1;
        await store.appendActivity({
          kind: 'popup-blocked', hostname: decision.hostname,
          message: `Closed a popup destination explicitly blocked by you: ${decision.hostname}.`
        });
        clickIntents.removeCandidate(details.tabId);
        popupTargets.remove(details.tabId);
        return;
      } catch {
        // The browser may have already prevented or closed the target.
      }
    } else if (decision.action === 'observe') {
      popupSessionStats.observed += 1;
    }
  }

  if (!await ensureSiteObservationEnabled()) return;
  clickIntents.registerCandidate({
    tabId: details.tabId,
    openerTabId: details.sourceTabId,
    openerFrameId: details.sourceFrameId,
    initialUrl: details.url,
    timestamp: Date.now()
  });
  scheduleDuplicatePopupReview();
  await flushDuplicateWindowSignals();
}

async function recordLearningNavigation(details, timestamp) {
  if (!Number.isInteger(details?.tabId) || shouldExcludeLearningUrl(details?.url)) return;

  let tab;
  try { tab = await browserApi.tabs.get(details.tabId); }
  catch { return; }
  // Fail closed if the browser does not provide an explicit non-incognito value.
  if (!tab || tab.incognito !== false) return;

  const hostname = new URL(details.url).hostname.toLowerCase();
  const current = await learningStore.read();
  if (!current.enabled) return;
  let site = current.sites.find((item) => item.hostname === hostname);
  if (!site) {
    const candidate = getAutoEnrollmentHostname({
      learning: current, url: details.url, incognito: tab.incognito, tabActive: tab.active === true
    });
    if (!candidate) return;
    try {
      await learningStore.setSiteEnabled(candidate, true);
      site = { hostname: candidate, enabled: true };
    } catch {
      // Capacity or validation failures are fail-closed and do not interrupt browsing.
      return;
    }
  }
  // A paused site stays paused. Auto-enrollment never silently resumes it.
  if (!site.enabled) return;

  // Suppress rapid reload/redirect duplicates for this tab and hostname. Only
  // aggregate daily counts are persisted; the URL and this timing map are ephemeral.
  const key = `${details.tabId}:${hostname}`;
  const previous = learningNavigationDedup.get(key) ?? 0;
  if (timestamp - previous < 15_000) return;
  learningNavigationDedup.set(key, timestamp);
  for (const [entry, lastSeen] of learningNavigationDedup) {
    if (timestamp - lastSeen > 60_000) learningNavigationDedup.delete(entry);
  }
  while (learningNavigationDedup.size > 512) {
    learningNavigationDedup.delete(learningNavigationDedup.keys().next().value);
  }
  await learningStore.recordNavigation({ hostname, day: localDayKey(new Date(timestamp)) });
}

async function onCommittedNavigation(details) {
  if (details.frameId !== 0) return;
  const timestamp = Date.now();
  const popupTarget = popupTargets.get(details.tabId, timestamp);
  if (popupTarget) {
    const state = await store.read();
    const mode = state.globalEnabled ? state.preferences.popupProtectionMode : 'off';
    const decision = decidePopupAction({
      mode,
      destinationUrl: details.url,
      blockedDomains: state.preferences.popupBlockedDomains,
      allowedDomains: state.preferences.popupAllowedDomains
    });
    if (decision.action === 'close') {
      try {
        await browserApi.tabs.remove(details.tabId);
        popupSessionStats.blocked += 1;
        await store.appendActivity({
          kind: 'popup-blocked',
          hostname: decision.hostname,
          message: `Closed a popup after its final destination matched your blocklist: ${decision.hostname}.`
        });
        clickIntents.removeCandidate(details.tabId);
        popupTargets.remove(details.tabId);
        return;
      } catch {
        // The tab may already have been closed by the user or the browser.
      }
    }
    // about:blank and other non-web intermediary commits are not final URL
    // evidence. Keep the short-lived ID so a later HTTP(S) commit is checked.
    if (decision.reason !== 'non-web-or-credential-url' && decision.reason !== 'unparseable-destination') {
      popupTargets.remove(details.tabId);
    }
  }

  if (!await ensureSiteObservationEnabled()) return;
  clickIntents.observeNavigation({ tabId: details.tabId, url: details.url, timestamp });
  scheduleDuplicatePopupReview();
  await flushDuplicateWindowSignals();
  try { await recordLearningNavigation(details, timestamp); }
  catch (error) { console.error(`${APP_NAME}: local learning observation failed`, error); }
}

async function onActivatedTab({ tabId }) {
  if (!Number.isSafeInteger(tabId) || !await ensureSiteObservationEnabled()) return;
  let tab;
  try { tab = await browserApi.tabs.get(tabId); }
  catch { return; }
  if (!tab || tab.incognito !== false || tab.active !== true || shouldExcludeLearningUrl(tab.url)) return;
  try {
    const learning = await learningStore.read();
    // Only activation of a not-yet-enrolled site can enroll it. Existing enrolled
    // sites are not counted again merely because the user switches tabs.
    const candidate = getAutoEnrollmentHostname({
      learning, url: tab.url, incognito: tab.incognito, tabActive: tab.active
    });
    if (!candidate) return;
    await recordLearningNavigation({ tabId, url: tab.url }, Date.now());
  } catch (error) {
    console.error(`${APP_NAME}: automatic website enrollment failed`, error);
  }
}

browserApi.tabs.onActivated.addListener(onActivatedTab);

const navigationHandlers = { onCreatedNavigationTarget, onCommitted: onCommittedNavigation };
let navigationListenersAttached = attachNavigationEventListeners(browserApi.webNavigation, navigationHandlers);

function detachNavigationListeners() {
  if (navigationListenersAttached) {
    detachNavigationEventListeners(browserApi.webNavigation, navigationHandlers);
    navigationListenersAttached = false;
  }
}

async function synchronizeNavigationListeners() {
  const state = await store.read();
  const needsNavigationEvents = siteObservationEnabled || (state.globalEnabled && state.preferences.popupProtectionMode !== 'off');
  const hasNavigationAccess = await browserApi.permissions.contains({ permissions: ['webNavigation'] });
  if (needsNavigationEvents && hasNavigationAccess && !navigationListenersAttached) {
    navigationListenersAttached = attachNavigationEventListeners(browserApi.webNavigation, navigationHandlers);
  } else if ((!needsNavigationEvents || !hasNavigationAccess) && navigationListenersAttached) {
    detachNavigationListeners();
  }
  return navigationListenersAttached;
}

async function synchronizeDownloadObserver() {
  const settings = await downloadCoordinator.getSettings();
  const requested = settings.interceptionEnabled;
  const [hasRequiredPermissions, hasAllSiteAccess] = await Promise.all([
    downloadCoordinator.hasPermission({ permissions: ['downloads', 'alarms', 'webRequest'] }),
    downloadCoordinator.hasPermission({ origins: [...SITE_HOST_PATTERNS] })
  ]);
  const requiredApis = typeof browserApi.downloads?.pause === 'function'
    && typeof browserApi.downloads?.resume === 'function'
    && typeof browserApi.webRequest?.onBeforeRequest?.addListener === 'function'
    && typeof browserApi.webRequest?.onBeforeRedirect?.addListener === 'function'
    && typeof browserApi.alarms?.create === 'function';
  const enabled = requested && hasRequiredPermissions && hasAllSiteAccess && requiredApis;
  const result = await syncDownloadClickObserverRegistration({
    permissions: browserApi.permissions,
    scripting: browserApi.scripting,
    enabled
  });
  const tabs = await browserApi.tabs.query({}).catch(() => []);
  if (enabled && result.enabled && typeof browserApi.scripting?.executeScript === 'function') {
    await Promise.all((tabs ?? []).filter((tab) => Number.isSafeInteger(tab.id)).map((tab) =>
      browserApi.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/content/download-click-observer.js'] }).catch(() => null)));
  }
  if (typeof browserApi.tabs?.sendMessage === 'function') {
    await Promise.all((tabs ?? []).filter((tab) => Number.isSafeInteger(tab.id)).map((tab) =>
      browserApi.tabs.sendMessage(tab.id, { type: 'download:observer-state', enabled: enabled && result.enabled }).catch(() => null)));
  }
  return { ...result, enabled: enabled && result.enabled, requiredPermissions: hasRequiredPermissions };
}

async function synchronizeSiteAccess() {
  const result = await syncClickObserverRegistration({
    permissions: browserApi.permissions,
    scripting: browserApi.scripting
  });
  const currentState = await store.read();
  let insightsResult = { enabled: false, registered: false };
  try {
    insightsResult = await syncSiteInsightsObserverRegistration({
      permissions: browserApi.permissions,
      scripting: browserApi.scripting,
      enabled: currentState.globalEnabled
    });
  } catch (error) {
    console.warn(`${APP_NAME}: site-insights observer is unavailable in this browser package`, error);
  }
  siteInsightsObserverEnabled = Boolean(insightsResult.enabled && insightsResult.registered);

  if (result.enabled) {
    if (!navigationListenersAttached) {
      navigationListenersAttached = attachNavigationEventListeners(browserApi.webNavigation, navigationHandlers);
    }
    siteObservationEnabled = Boolean(navigationListenersAttached);
    if (!siteObservationEnabled && result.registered) {
      await browserApi.scripting.unregisterContentScripts({ ids: ['localcache-next-click-observer'] });
    }
  } else {
    siteObservationEnabled = false;
    clickIntents.intentsByTab.clear();
    clickIntents.candidatesByTab.clear();
  }
  await synchronizeNavigationListeners();

  return { ...result, enabled: siteObservationEnabled, registered: siteObservationEnabled && result.registered, siteInsightsEnabled: siteInsightsObserverEnabled };
}

async function ensureSiteObservationEnabled() {
  const [hasHostAccess, hasNavigationAccess] = await Promise.all([
    browserApi.permissions.contains({ origins: [...SITE_HOST_PATTERNS] }),
    browserApi.permissions.contains({ permissions: ['webNavigation'] })
  ]);
  if (!hasHostAccess || !hasNavigationAccess) {
    if (siteObservationEnabled) await synchronizeSiteAccess();
    return false;
  }
  if (siteObservationEnabled) return true;
  const result = await synchronizeSiteAccess();
  return result.enabled;
}


browserApi.tabs.onRemoved.addListener((tabId) => {
  clickIntents.removeCandidate(tabId);
  downloadCoordinator.clicks.removeTab(tabId);
  popupTargets.remove(tabId);
  for (const key of learningNavigationDedup.keys()) {
    if (key.startsWith(`${tabId}:`)) learningNavigationDedup.delete(key);
  }
});

async function openDashboardFromActiveTab() {
  const [activeTab] = await browserApi.tabs.query({ active: true, lastFocusedWindow: true });
  const options = createDashboardLaunchOptions(
    browserApi.runtime.getURL('src/ui/dashboard.html'),
    isWebTab(activeTab) ? activeTab : null
  );
  await browserApi.tabs.create(options);
}

browserApi.commands?.onCommand?.addListener(async (command) => {
  if (command === 'open-dashboard') {
    await openDashboardFromActiveTab();
  }
});

browserApi.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm?.name === FILTER_UPDATE_ALARM_NAME) {
    runScheduledFilterUpdates().catch((error) => console.error(`${APP_NAME}: scheduled filter updates failed`, error));
  }
});

/**
 * All durable engines use one lifecycle reconciler. This makes worker starts,
 * browser restarts, installation and permission changes converge on the same
 * state instead of relying on independent fire-and-forget boot tasks.
 */
const startupReconciler = createStartupReconciler([
  { name: 'settings', run: () => store.read() },
  { name: 'networkProtection', run: (reason) => reconcileNetworkRules(`startup:${reason}`) },
  { name: 'siteObservers', run: () => synchronizeSiteAccess() },
  { name: 'popupNavigation', run: () => synchronizeNavigationListeners() },
  {
    name: 'downloads',
    run: async () => {
      const initialized = await downloadCoordinator.initialize();
      const coordinator = await downloadCoordinator.onPermissionsChanged();
      const observer = await synchronizeDownloadObserver();
      return { initialized, ...coordinator, observer };
    }
  },
  { name: 'filterUpdateScheduler', run: () => initializeFilterUpdateScheduler() },
  { name: 'learningMaintenance', run: () => learningStore.runDailyMaintenance() }
], {
  onError: ({ name, reason, error }) => {
    console.error(`${APP_NAME}: ${name} startup reconciliation failed (${reason})`, error);
  }
});

function reconcileAllServices(reason) {
  return startupReconciler(reason).then((report) => {
    if (!report.ok) {
      const failed = Object.entries(report.results).filter(([, result]) => !result.ok).map(([name]) => name);
      console.warn(`${APP_NAME}: startup completed with unavailable services: ${failed.join(', ')}`);
    }
    return report;
  });
}

// First install opens the dashboard for the one user-gesture permission grant.
// Updates never interrupt browsing. All already-permitted services start either way.
browserApi.runtime.onInstalled?.addListener((details) => {
  if (details?.reason === 'install') {
    const welcomeUrl = `${browserApi.runtime.getURL('src/ui/dashboard.html')}?welcome=1`;
    browserApi.tabs.create({ url: welcomeUrl }).catch((error) => {
      console.error(`${APP_NAME}: could not open first-run setup`, error);
    });
  }
  reconcileAllServices(`installed:${details?.reason ?? 'unknown'}`).catch((error) => {
    console.error(`${APP_NAME}: installation reconciliation failed`, error);
  });
});

browserApi.runtime.onStartup?.addListener(() => {
  reconcileAllServices('browser-startup').catch((error) => {
    console.error(`${APP_NAME}: browser-startup reconciliation failed`, error);
  });
});

// A permission change re-runs the complete, idempotent service reconciliation.
// Revoked grants unregister dependent observers and stop only affected engines.
browserApi.permissions.onAdded?.addListener(() => {
  reconcileAllServices('permission-added').catch((error) => {
    console.error(`${APP_NAME}: permission-add reconciliation failed`, error);
  });
});
browserApi.permissions.onRemoved?.addListener((removed) => {
  const prepare = removed?.permissions?.includes('alarms')
    ? disableScheduledUpdatesForMissingAlarmPermission()
    : Promise.resolve();
  prepare.then(() => reconcileAllServices('permission-removed')).catch((error) => {
    console.error(`${APP_NAME}: permission-removal reconciliation failed`, error);
  });
});

// A worker may be started for messages/alarms without a full browser restart.
// Reconcile once on every worker load so MV3 suspension never leaves services
// dependent on stale in-memory listener state.
reconcileAllServices('worker-start').catch((error) => {
  console.error(`${APP_NAME}: worker-start reconciliation failed`, error);
});