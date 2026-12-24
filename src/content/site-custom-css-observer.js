(() => {
  'use strict';
  const INSTALL_KEY = '__localcacheNextSiteCustomCssObserverV1';
  const STATE_STORAGE_KEY = 'localcache.next.state.v1';
  const CSS_STORAGE_KEY = 'localcache.next.siteCustomCss.v1';
  const STYLE_ID = 'localcache-next-site-custom-css';
  const PREVIEW_STYLE_ID = 'localcache-next-site-custom-css-preview';
  if (globalThis[INSTALL_KEY] || !globalThis.document) return;
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api?.runtime?.sendMessage || !api?.storage?.local?.get) return;
  const hostname = location.hostname.toLowerCase();
  if (!['http:', 'https:'].includes(location.protocol) || !hostname || !hostname.includes('.')
    || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')
    || /^\d+(?:\.\d+){3}$/.test(hostname) || hostname.includes(':')) return;
  const sensitive = /(^|[.-])(account|accounts|auth|bank|banking|checkout|health|identity|kyc|medical|payment|payments|signin|tax|wallet)([.-]|$)/i;
  const sensitivePath = /(?:^|[\/_-])(?:account|auth|checkout|identity|kyc|login|medical|oauth|payment|signin|tax|verify|health|banking)(?:$|[\/_-])/i;
  if (sensitive.test(hostname) || sensitivePath.test(location.pathname)) return;
  globalThis[INSTALL_KEY] = true;

  function setStyle(id, css) {
    let style = document.getElementById(id);
    const value = typeof css === 'string' ? css : '';
    if (!value.trim()) {
      style?.remove();
      return;
    }
    if (!style) {
      style = document.createElement('style');
      style.id = id;
      style.dataset.localcacheOwned = 'true';
      (document.head || document.documentElement).append(style);
    }
    style.textContent = value;
  }

  async function refreshSavedStyle() {
    try {
      const values = await api.storage.local.get([STATE_STORAGE_KEY, CSS_STORAGE_KEY]);
      const state = values?.[STATE_STORAGE_KEY];
      if (!state || state.globalEnabled === false || state.siteOverrides?.[hostname] === false) {
        setStyle(STYLE_ID, '');
        setStyle(PREVIEW_STYLE_ID, '');
        return;
      }
      const cssState = values?.[CSS_STORAGE_KEY];
      const entry = Array.isArray(cssState?.sites) ? cssState.sites.find((site) => site.hostname === hostname) : null;
      setStyle(STYLE_ID, typeof entry?.css === 'string' ? entry.css : '');
    } catch {
      setStyle(STYLE_ID, '');
    }
  }

  function onMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'site-css:apply') {
      setStyle(PREVIEW_STYLE_ID, '');
      setStyle(STYLE_ID, message.css);
    } else if (message.type === 'site-css:preview') {
      setStyle(PREVIEW_STYLE_ID, message.css);
    } else if (message.type === 'site-css:undo-preview') {
      setStyle(PREVIEW_STYLE_ID, '');
    } else if (message.type === 'site-css:clear') {
      setStyle(PREVIEW_STYLE_ID, '');
      setStyle(STYLE_ID, '');
    }
  }

  api.runtime.onMessage?.addListener(onMessage);
  api.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes?.[STATE_STORAGE_KEY] || changes?.[CSS_STORAGE_KEY]) refreshSavedStyle();
  });
  refreshSavedStyle();
})();
