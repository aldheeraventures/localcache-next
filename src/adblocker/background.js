const SETTINGS_KEY = 'localcache.adblock.settings.v2';
const RULESETS = Object.freeze({ easylist: 'easylist_network', easyprivacy: 'easyprivacy_network' });
const ALLOWLIST_RULE_START = 7_000_000;
const MAX_ALLOWLIST_DOMAINS = 1_000;
const DEFAULT_SETTINGS = Object.freeze({
  schemaVersion: 2,
  enabled: true,
  lists: { easylist: true, easyprivacy: true },
  allowlist: []
});

// Remove only rule-ID ranges previously owned by LocalCache Next. Chrome keeps
// dynamic DNR rules across updates, even when the code that created them is gone.
const LEGACY_RULE_RANGES = Object.freeze([
  [1_000_000, 1_099_999], // prior per-site bypass rules
  [1_300_000, 1_309_999], // prior built-in dynamic filter rules
  [2_000_001, 2_004_000]  // prior reviewed custom-filter rules
]);

let reconciliationQueue = Promise.resolve();

function canonicalDomain(value) {
  if (typeof value !== 'string' || value.length > 253) return null;
  const raw = value.trim().toLowerCase().replace(/\.$/, '');
  if (!raw || /[\/?#:@\s]/.test(raw)) return null;
  try {
    const hostname = new URL('https://' + raw).hostname;
    if (hostname !== raw || !hostname.includes('.') || hostname.length > 253) return null;
    if (/^\d+(?:\.\d+){3}$/.test(hostname) || hostname.includes(':')) return null;
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')
      || hostname.endsWith('.internal') || hostname.endsWith('.onion')) return null;
    const labels = hostname.split('.');
    if (labels.some((label) => !label || label.length > 63
      || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) return null;
    return hostname;
  } catch {
    return null;
  }
}

function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawLists = source.lists && typeof source.lists === 'object' && !Array.isArray(source.lists)
    ? source.lists : {};
  const allowlist = Array.isArray(source.allowlist)
    ? [...new Set(source.allowlist.map(canonicalDomain).filter(Boolean))].sort().slice(0, MAX_ALLOWLIST_DOMAINS)
    : [];
  return {
    schemaVersion: 2,
    enabled: source.enabled !== false,
    lists: {
      easylist: rawLists.easylist !== false,
      easyprivacy: rawLists.easyprivacy !== false
    },
    allowlist
  };
}

async function readSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  if (!stored[SETTINGS_KEY]) {
    return { ...DEFAULT_SETTINGS, lists: { ...DEFAULT_SETTINGS.lists }, allowlist: [] };
  }
  return normalizeSettings(stored[SETTINGS_KEY]);
}

async function removeLegacyDynamicRules() {
  const dnr = chrome.declarativeNetRequest;
  if (typeof dnr?.getDynamicRules !== 'function' || typeof dnr?.updateDynamicRules !== 'function') return;
  const rules = await dnr.getDynamicRules();
  const removeRuleIds = rules
    .filter((rule) => LEGACY_RULE_RANGES.some(([start, end]) => rule.id >= start && rule.id <= end))
    .map((rule) => rule.id);
  if (removeRuleIds.length) await dnr.updateDynamicRules({ removeRuleIds });
}

async function syncStaticRulesets(settings) {
  const dnr = chrome.declarativeNetRequest;
  const currentlyEnabled = new Set(await dnr.getEnabledRulesets());
  const wanted = new Set();
  if (settings.enabled) {
    for (const key of Object.keys(RULESETS)) {
      if (settings.lists[key]) wanted.add(RULESETS[key]);
    }
  }
  const enableRulesetIds = [...wanted].filter((id) => !currentlyEnabled.has(id));
  const disableRulesetIds = [...currentlyEnabled]
    .filter((id) => Object.values(RULESETS).includes(id) && !wanted.has(id));
  if (enableRulesetIds.length || disableRulesetIds.length) {
    await dnr.updateEnabledRulesets({ enableRulesetIds, disableRulesetIds });
  }
}

function makeAllowlistRules(domains) {
  return domains.slice(0, MAX_ALLOWLIST_DOMAINS).map((domain, index) => ({
    id: ALLOWLIST_RULE_START + index,
    priority: 10_000,
    action: { type: 'allowAllRequests' },
    condition: {
      requestDomains: [domain],
      resourceTypes: ['main_frame']
    }
  }));
}

async function syncAllowlistRules(settings) {
  const dnr = chrome.declarativeNetRequest;
  const allRules = await dnr.getDynamicRules();
  const oldRules = allRules.filter((rule) => rule.id >= ALLOWLIST_RULE_START
    && rule.id < ALLOWLIST_RULE_START + MAX_ALLOWLIST_DOMAINS);
  const desired = makeAllowlistRules(settings.allowlist);
  const desiredById = new Map(desired.map((rule) => [rule.id, rule]));
  const oldById = new Map(oldRules.map((rule) => [rule.id, rule]));
  const removeRuleIds = [];
  const addRules = [];
  for (const [id, oldRule] of oldById) {
    const next = desiredById.get(id);
    if (!next || JSON.stringify(oldRule) !== JSON.stringify(next)) removeRuleIds.push(id);
  }
  for (const [id, next] of desiredById) {
    const old = oldById.get(id);
    if (!old || JSON.stringify(old) !== JSON.stringify(next)) addRules.push(next);
  }
  if (removeRuleIds.length || addRules.length) {
    await dnr.updateDynamicRules({ removeRuleIds, addRules });
  }
}

async function reconcile(reason) {
  await removeLegacyDynamicRules();
  const settings = await readSettings();
  await syncStaticRulesets(settings);
  await syncAllowlistRules(settings);
  return { reason, settings };
}

function queueReconcile(reason) {
  const operation = reconciliationQueue.then(() => reconcile(reason));
  reconciliationQueue = operation.catch((error) => {
    console.error('[LocalCache Ad Blocker] Protection reconciliation failed:', error);
  });
  return operation;
}

async function saveSettings(next, previous) {
  const normalized = normalizeSettings(next);
  await chrome.storage.local.set({ [SETTINGS_KEY]: normalized });
  try {
    await queueReconcile('settings-changed');
  } catch (error) {
    // Roll back the saved switch state if the browser rejected the rule update.
    await chrome.storage.local.set({ [SETTINGS_KEY]: previous });
    await queueReconcile('settings-rollback').catch(() => {});
    throw new Error('The browser could not apply that protection change. Your previous setting was restored.');
  }
  return normalized;
}

async function updateSettings(mutator) {
  const current = await readSettings();
  const next = mutator({
    ...current,
    lists: { ...current.lists },
    allowlist: [...current.allowlist]
  });
  return saveSettings(next, current);
}

async function handleMessage(message, sender) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    throw new Error('Invalid request.');
  }
  if (sender?.id !== chrome.runtime.id
    || typeof sender?.url !== 'string'
    || !sender.url.startsWith(chrome.runtime.getURL(''))) {
    throw new Error('This action is available only inside the LocalCache extension.');
  }

  switch (message.type) {
    case 'GET_STATE':
      return { ok: true, settings: await readSettings() };
    case 'SET_GLOBAL_ENABLED': {
      if (typeof message.enabled !== 'boolean') throw new Error('The enabled state must be true or false.');
      const settings = await updateSettings((draft) => ({ ...draft, enabled: message.enabled }));
      return { ok: true, settings };
    }
    case 'SET_LIST_ENABLED': {
      if (!Object.hasOwn(RULESETS, message.list) || typeof message.enabled !== 'boolean') {
        throw new Error('Unknown filter list or invalid state.');
      }
      const settings = await updateSettings((draft) => ({
        ...draft,
        lists: { ...draft.lists, [message.list]: message.enabled }
      }));
      return { ok: true, settings };
    }
    case 'SET_SITE_ALLOWED': {
      const domain = canonicalDomain(message.domain);
      if (!domain || typeof message.allowed !== 'boolean') throw new Error('Enter a valid website domain.');
      const settings = await updateSettings((draft) => {
        const set = new Set(draft.allowlist);
        if (message.allowed) set.add(domain);
        else set.delete(domain);
        if (set.size > MAX_ALLOWLIST_DOMAINS) {
          throw new Error('The allowlist is full. Remove a website before adding another.');
        }
        return { ...draft, allowlist: [...set].sort() };
      });
      return { ok: true, settings };
    }
    default:
      throw new Error('Unknown request.');
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: String(error?.message || 'Request failed.') }));
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  (async () => {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    if (!stored[SETTINGS_KEY]) {
      await chrome.storage.local.set({
        [SETTINGS_KEY]: { ...DEFAULT_SETTINGS, lists: { ...DEFAULT_SETTINGS.lists }, allowlist: [] }
      });
    }
    await queueReconcile('installed');
  })().catch((error) => {
    console.error('[LocalCache Ad Blocker] Installation setup failed:', error);
  });
});

chrome.runtime.onStartup.addListener(() => {
  queueReconcile('browser-startup').catch(() => {});
});
queueReconcile('service-worker-startup').catch(() => {});
