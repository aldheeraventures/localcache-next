import { DownloadCoordinator } from './download-coordinator.js';
import { InstallIdentityStore } from '../core/install-identity.js';
import { callWebExtensionMethod } from '../protection/download-manager.js';
import { isExtensionUiSender } from '../platform/sender-policy.js';
import { validateMessage } from '../shared/message-schema.js';
import { decideWebRequestAction, selectOperaRules } from '../protection/webrequest-rule-matcher.js';
import { decidePopupAction, normalizePopupHostname } from '../protection/popup-policy.js';
import { PopupTargetRegistry } from '../protection/popup-targets.js';

const api = globalThis.browser ?? globalThis.chrome;
const storageAdapter = {
  get: (...args) => callWebExtensionMethod(api.storage.local, 'get', args, api.runtime),
  set: (...args) => callWebExtensionMethod(api.storage.local, 'set', args, api.runtime),
  remove: (...args) => callWebExtensionMethod(api.storage.local, 'remove', args, api.runtime)
};
const installIdentity = new InstallIdentityStore({ storageArea: storageAdapter });
const downloadCoordinator = new DownloadCoordinator({ api, installIdentity });
const STATE_KEY = 'localcache.opera.network.v1';
const DEFAULT_STATE = Object.freeze({ globalEnabled: true, adsEnabled: false, minersEnabled: false, popupProtectionMode: 'observe', popupBlockedDomains: [], popupAllowedDomains: [] });
const URL_FILTER = { urls: ['http://*/*', 'https://*/*'] };
let currentState = { ...DEFAULT_STATE };
let adsRules = [];
let minerRules = [];
let activeRules = [];
let listenerAttached = false;
let initialization = Promise.resolve();
let popupListenerAttached = false;
let popupCommittedListenerAttached = false;
const popupTargets = new PopupTargetRegistry();
const popupSessionStats = { observed: 0, blocked: 0 };

function storageGet(key) {
  return new Promise((resolve) => api.storage.local.get(key, (value) => resolve(value?.[key] ?? null)));
}
function storageSet(value) {
  return new Promise((resolve, reject) => api.storage.local.set({ [STATE_KEY]: value }, () => {
    const error = api.runtime.lastError;
    if (error) reject(new Error(error.message)); else resolve();
  }));
}
function permissionContains(request) {
  return new Promise((resolve) => api.permissions.contains(request, resolve));
}
async function loadRuleFile(path) {
  const response = await fetch(api.runtime.getURL(path), { cache: 'no-store', credentials: 'omit' });
  if (!response.ok) throw new Error(`Could not load packaged protection data: ${path}`);
  return response.json();
}

function onBeforeRequest(details) {
  if (!currentState.globalEnabled || !activeRules.length) return {};
  const result = decideWebRequestAction(activeRules, details);
  return result.action === 'block' ? { cancel: true } : {};
}

function syncListener() {
  const shouldAttach = activeRules.length > 0;
  if (shouldAttach && !listenerAttached) {
    api.webRequest.onBeforeRequest.addListener(onBeforeRequest, URL_FILTER, ['blocking']);
    listenerAttached = true;
  } else if (!shouldAttach && listenerAttached) {
    api.webRequest.onBeforeRequest.removeListener(onBeforeRequest);
    listenerAttached = false;
  }
}

function onCreatedNavigationTarget(details) {
  popupTargets.add({ tabId: details?.tabId, sourceTabId: details?.sourceTabId });
  const decision = decidePopupAction({
    mode: currentState.globalEnabled ? currentState.popupProtectionMode : 'off',
    destinationUrl: details?.url,
    blockedDomains: currentState.popupBlockedDomains,
    allowedDomains: currentState.popupAllowedDomains
  });
  if (decision.action === 'observe') popupSessionStats.observed += 1;
  if (decision.action !== 'close' || !Number.isInteger(details?.tabId)) return;
  try {
    api.tabs.remove(details.tabId, () => {
      if (api.runtime.lastError) return;
      popupSessionStats.blocked += 1;
      popupTargets.remove(details.tabId);
    });
  } catch (error) {
    console.warn('LocalCache could not close a blocked popup target:', error);
  }
}


function onPopupNavigationCommitted(details) {
  if (details?.frameId !== 0 || !popupTargets.get(details.tabId)) return;
  const decision = decidePopupAction({
    mode: currentState.globalEnabled ? currentState.popupProtectionMode : 'off',
    destinationUrl: details.url,
    blockedDomains: currentState.popupBlockedDomains,
    allowedDomains: currentState.popupAllowedDomains
  });
  if (decision.action === 'close') {
    try {
      api.tabs.remove(details.tabId, () => {
        if (api.runtime.lastError) return;
        popupSessionStats.blocked += 1;
        popupTargets.remove(details.tabId);
      });
      return;
    } catch (error) {
      console.warn('LocalCache could not close a popup after its final destination committed:', error);
    }
  }
  if (!['non-web-or-credential-url', 'unparseable-destination'].includes(decision.reason)) {
    popupTargets.remove(details.tabId);
  }
}

async function reconcilePopupListener() {
  const hasPermission = await permissionContains({ permissions: ['webNavigation'] });
  const supported = typeof api.webNavigation?.onCreatedNavigationTarget?.addListener === 'function'
    && typeof api.tabs?.remove === 'function';
  const shouldAttach = hasPermission && supported && currentState.globalEnabled && currentState.popupProtectionMode !== 'off';
  if (shouldAttach && !popupListenerAttached) {
    try {
      api.webNavigation.onCreatedNavigationTarget.addListener(onCreatedNavigationTarget);
      popupListenerAttached = true;
    } catch { popupListenerAttached = false; }
    if (popupListenerAttached && typeof api.webNavigation.onCommitted?.addListener === 'function') {
      try {
        api.webNavigation.onCommitted.addListener(onPopupNavigationCommitted);
        popupCommittedListenerAttached = true;
      } catch { popupCommittedListenerAttached = false; }
    }
  } else if (!shouldAttach && popupListenerAttached) {
    try { api.webNavigation.onCreatedNavigationTarget.removeListener(onCreatedNavigationTarget); } catch { /* permission was revoked */ }
    if (popupCommittedListenerAttached) {
      try { api.webNavigation.onCommitted.removeListener(onPopupNavigationCommitted); } catch { /* permission was revoked */ }
      popupCommittedListenerAttached = false;
    }
    popupListenerAttached = false;
  }
  return { supported, hasNavigationAccess: hasPermission, listenerAttached: popupListenerAttached };
}

async function reconcile() {
  const granted = await permissionContains({
    permissions: ['webRequest', 'webRequestBlocking'],
    origins: ['http://*/*', 'https://*/*']
  });
  const webRequestAvailable = typeof api.webRequest?.onBeforeRequest?.addListener === 'function';
  activeRules = granted && webRequestAvailable ? selectOperaRules({
    globalEnabled: currentState.globalEnabled,
    adsEnabled: currentState.adsEnabled,
    minersEnabled: currentState.minersEnabled,
    adsRules,
    minerRules
  }) : [];
  syncListener();
  const popupProtection = await reconcilePopupListener();
  return {
    permissionsGranted: granted,
    supported: webRequestAvailable,
    popupProtection: { ...popupProtection, globalEnabled: currentState.globalEnabled, finalCommitRecheck: typeof api.webNavigation?.onCommitted?.addListener === 'function', mode: currentState.popupProtectionMode, blockedDomainCount: currentState.popupBlockedDomains.length, allowedDomainCount: currentState.popupAllowedDomains.length, session: { ...popupSessionStats } },
    activeRuleCount: activeRules.length,
    adsEnabled: currentState.adsEnabled,
    minersEnabled: currentState.minersEnabled,
    scope: 'all-websites',
    note: 'Opera MV2 webRequest adapter is a local preview; rules with third-party classification are skipped rather than approximated.'
  };
}

function normalizeDomainList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(normalizePopupHostname).filter(Boolean))].slice(0, 50).sort();
}

async function saveAndReconcile(next) {
  currentState = {
    globalEnabled: next.globalEnabled !== false,
    adsEnabled: next.adsEnabled === true,
    minersEnabled: next.minersEnabled === true,
    popupProtectionMode: ['off', 'observe', 'enforce'].includes(next.popupProtectionMode) ? next.popupProtectionMode : DEFAULT_STATE.popupProtectionMode,
    popupBlockedDomains: normalizeDomainList(next.popupBlockedDomains),
    popupAllowedDomains: normalizeDomainList(next.popupAllowedDomains)
  };
  await storageSet(currentState);
  return reconcile();
}

async function initialize() {
  const stored = await storageGet(STATE_KEY);
  const saved = stored && typeof stored === 'object' ? stored : {};
  currentState = {
    ...DEFAULT_STATE, ...saved,
    popupProtectionMode: ['off', 'observe', 'enforce'].includes(saved.popupProtectionMode) ? saved.popupProtectionMode : DEFAULT_STATE.popupProtectionMode,
    popupBlockedDomains: normalizeDomainList(saved.popupBlockedDomains),
    popupAllowedDomains: normalizeDomainList(saved.popupAllowedDomains)
  };
  [adsRules, minerRules] = await Promise.all([
    loadRuleFile('rules/ads-and-trackers.json'),
    loadRuleFile('rules/cryptominers.json')
  ]);
  return reconcile();
}

async function downloadObserverAvailable() {
  const [hasPermissions, hasHostAccess] = await Promise.all([
    downloadCoordinator.hasPermission({ permissions: ['downloads', 'alarms', 'webRequest'] }),
    downloadCoordinator.hasPermission({ origins: ['http://*/*', 'https://*/*'] })
  ]);
  return hasPermissions && hasHostAccess
    && typeof api.downloads?.pause === 'function'
    && typeof api.downloads?.resume === 'function'
    && typeof api.webRequest?.onBeforeRequest?.addListener === 'function'
    && typeof api.webRequest?.onBeforeRedirect?.addListener === 'function'
    && typeof api.alarms?.create === 'function';
}

async function injectDownloadObserver(tabId, tabUrl) {
  if (!Number.isSafeInteger(tabId) || !/^https?:\/\//i.test(tabUrl || '') || typeof api.tabs?.executeScript !== 'function') return false;
  try {
    await callWebExtensionMethod(api.tabs, 'executeScript', [tabId, { file: 'src/content/download-click-observer.js', runAt: 'document_start' }], api.runtime);
    return true;
  } catch { return false; }
}

async function synchronizeDownloadObserver(enabledOverride = null) {
  const settings = await downloadCoordinator.getSettings();
  const requested = enabledOverride === null ? settings.interceptionEnabled : enabledOverride === true;
  const enabled = requested && await downloadObserverAvailable();
  const tabs = await callWebExtensionMethod(api.tabs, 'query', [{}], api.runtime).catch(() => []);
  for (const tab of tabs ?? []) {
    if (!Number.isSafeInteger(tab?.id)) continue;
    if (enabled) void injectDownloadObserver(tab.id, tab.url);
    try {
      await callWebExtensionMethod(api.tabs, 'sendMessage', [tab.id, { type: 'download:observer-state', enabled }], api.runtime);
    } catch { /* a tab may not have an eligible document or the script yet */ }
  }
  return { enabled };
}

api.tabs?.onUpdated?.addListener((tabId, changeInfo, tab) => {
  if (changeInfo?.status !== 'complete') return;
  void downloadCoordinator.getSettings().then(async (settings) => {
    if (settings.interceptionEnabled && await downloadObserverAvailable()) return injectDownloadObserver(tabId, tab?.url);
    return false;
  });
});

api.tabs?.onRemoved?.addListener((tabId) => downloadCoordinator.clicks.removeTab(tabId));
api.permissions?.onAdded?.addListener(() => {
  downloadCoordinator.onPermissionsChanged().catch(() => {}).finally(() => synchronizeDownloadObserver().catch(() => {}));
  initialization = reconcile().catch(() => null);
});
api.permissions?.onRemoved?.addListener(() => {
  downloadCoordinator.onPermissionsChanged().catch(() => {}).finally(() => synchronizeDownloadObserver(false).catch(() => {}));
  initialization = reconcile().catch(() => null);
});

initialization = initialize().catch((error) => {
  console.error('LocalCache Opera protection initialization failed:', error);
  return null;
});

downloadCoordinator.initialize().then(() => downloadCoordinator.onPermissionsChanged()).then(() => synchronizeDownloadObserver()).catch((error) => {
  console.error('LocalCache Opera download queue initialization failed:', error);
});

api.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes[STATE_KEY]) return;
  const next = changes[STATE_KEY].newValue ?? {};
  currentState = {
    globalEnabled: next.globalEnabled !== false,
    adsEnabled: next.adsEnabled === true,
    minersEnabled: next.minersEnabled === true,
    popupProtectionMode: ['off', 'observe', 'enforce'].includes(next.popupProtectionMode) ? next.popupProtectionMode : DEFAULT_STATE.popupProtectionMode,
    popupBlockedDomains: normalizeDomainList(next.popupBlockedDomains),
    popupAllowedDomains: normalizeDomainList(next.popupAllowedDomains)
  };
  initialization = reconcile().catch(() => null);
});

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const validation = validateMessage(message);
  if (!validation.ok) { sendResponse({ ok: false, error: validation.error }); return false; }
  const isClick = message.type === 'download:record-click';
  const isObserverStatus = message.type === 'download:observer-status';
  const isTopFrameContent = sender?.id === api.runtime.id && sender?.tab && sender?.frameId === 0;
  if (isClick ? !isTopFrameContent : isObserverStatus ? !isTopFrameContent : !isExtensionUiSender(sender, api.runtime)) return false;
  const operation = downloadCoordinator.handleMessage(message, sender);
  if (operation === null) return false;
  Promise.resolve(operation).then(async (result) => {
    if (message.type === 'download:interception-set') {
      const access = await synchronizeDownloadObserver(message.enabled === true);
      if (message.enabled === true && !access.enabled) {
        await downloadCoordinator.handleMessage({ type: 'download:interception-set', enabled: false }, sender);
        throw new Error('The download observer could not be enabled with the available permissions and APIs. Native downloads remain unchanged.');
      }
    }
    sendResponse(result);
  }).catch((error) => sendResponse({ ok: false, error: error?.message ?? 'Download manager request failed.' }));
  return true;
});

api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'LOCALCACHE_OPERA_GET_STATE') {
    initialization.then(async () => sendResponse({ ok: true, state: currentState, protection: await reconcile() }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message?.type === 'LOCALCACHE_OPERA_SET_STATE') {
    initialization.then(() => saveAndReconcile(message.state ?? {}))
      .then((protection) => sendResponse({ ok: true, state: currentState, protection }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  return false;
});
