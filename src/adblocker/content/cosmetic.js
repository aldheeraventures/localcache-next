(() => {
  'use strict';

  const SETTINGS_KEY = 'localcache.adblock.settings.v2';
  const CATALOG = globalThis.__LOCALCACHE_COSMETIC_FILTERS__;
  const MAX_SELECTORS = 4_000;
  const MAX_STYLE_CHARS = 250_000;
  let refreshQueue = Promise.resolve();

  function hostMatches(host, domain) {
    return host === domain || host.endsWith('.' + domain);
  }

  function isAllowed(host, domains) {
    return domains.some((domain) => typeof domain === 'string' && hostMatches(host, domain));
  }

  async function loadProtectionState() {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    const value = stored[SETTINGS_KEY] || {};
    const lists = value.lists && typeof value.lists === 'object' ? value.lists : {};
    return {
      enabled: value.enabled !== false,
      easylist: lists.easylist !== false,
      allowlist: Array.isArray(value.allowlist) ? value.allowlist : []
    };
  }

  function selectorsForHost(catalog, host) {
    const selectors = new Set(catalog.generic || []);
    const exclusions = new Set(catalog.globalExceptions || []);
    for (const [domain, values] of Object.entries(catalog.domainSelectors || {})) {
      if (hostMatches(host, domain)) for (const selector of values) selectors.add(selector);
    }
    for (const [domain, values] of Object.entries(catalog.genericExclusions || {})) {
      if (hostMatches(host, domain)) for (const selector of values) exclusions.add(selector);
    }
    for (const [domain, values] of Object.entries(catalog.domainExclusions || {})) {
      if (hostMatches(host, domain)) for (const selector of values) exclusions.add(selector);
    }
    for (const selector of exclusions) selectors.delete(selector);
    return [...selectors].slice(0, MAX_SELECTORS);
  }

  function buildStyleText(selectors) {
    const accepted = [];
    let total = 0;
    for (const selector of selectors) {
      if (typeof selector !== 'string' || !selector || selector.length > 600) continue;
      if (/[{};]/.test(selector) || /url\s*\(|expression\s*\(|:contains\(|:has-text\(|:matches-css\(|:xpath\(|:remove\b/i.test(selector)) continue;
      try {
        if (window.CSS && typeof CSS.supports === 'function' && !CSS.supports('selector(' + selector + ')')) continue;
      } catch {
        continue;
      }
      const line = selector + '{display:none!important;}\n';
      if (total + line.length > MAX_STYLE_CHARS) break;
      accepted.push(line);
      total += line.length;
    }
    return accepted.join('');
  }

  function updateStyle(text) {
    const existing = document.getElementById('localcache-adblock-cosmetic-rules');
    if (!text) {
      existing?.remove();
      return;
    }
    if (existing) {
      if (existing.textContent !== text) existing.textContent = text;
      return;
    }
    const add = () => {
      if (!document.documentElement || document.getElementById('localcache-adblock-cosmetic-rules')) return false;
      const style = document.createElement('style');
      style.id = 'localcache-adblock-cosmetic-rules';
      style.textContent = text;
      (document.head || document.documentElement).appendChild(style);
      return true;
    };
    if (add()) return;
    const observer = new MutationObserver(() => {
      if (add()) observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 5_000);
  }

  async function refresh() {
    const host = location.hostname.toLowerCase();
    if (!host || (location.protocol !== 'http:' && location.protocol !== 'https:')) {
      updateStyle('');
      return;
    }
    const state = await loadProtectionState();
    if (!state.enabled || !state.easylist || isAllowed(host, state.allowlist)) {
      updateStyle('');
      return;
    }
    if (!CATALOG || !Array.isArray(CATALOG.generic)) {
      updateStyle('');
      return;
    }
    updateStyle(buildStyleText(selectorsForHost(CATALOG, host)));
  }

  function queueRefresh() {
    refreshQueue = refreshQueue.then(refresh).catch(() => {
      updateStyle('');
      // Network request blocking remains active if cosmetic filtering cannot load.
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[SETTINGS_KEY]) queueRefresh();
  });

  queueRefresh();
})();
