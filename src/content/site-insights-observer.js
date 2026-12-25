(() => {
  'use strict';

  const INSTALL_KEY = '__localcacheNextSiteInsightsObserverV1';
  const STATE_STORAGE_KEY = 'localcache.next.state.v1';
  if (globalThis[INSTALL_KEY] || !globalThis.performance || !globalThis.document) return;
  globalThis[INSTALL_KEY] = true;

  const api = globalThis.browser ?? globalThis.chrome;
  if (!api?.runtime?.sendMessage) return;

  const MAX_RESOURCES = 10_000;
  const MAX_BYTES = 500_000_000;
  const MAX_LONG_TASK_MS = 600_000;
  const SAFE_TECHNOLOGIES = new Set([
    'react', 'vue', 'angular', 'nextjs', 'nuxt', 'svelte', 'gatsby', 'astro',
    'wordpress', 'shopify', 'drupal', 'magento', 'webflow', 'wix', 'squarespace',
    'laravel', 'django', 'rails', 'aspnet', 'jquery', 'bootstrap'
  ]);

  function isEligiblePage() {
    if (!['http:', 'https:'].includes(location.protocol)) return false;
    const host = location.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
      || /^\d+(?:\.\d+){3}$/.test(host) || host.includes(':')) return false;
    const sensitiveHost = /(^|[.-])(account|accounts|auth|bank|banking|checkout|health|identity|kyc|medical|payment|payments|signin|tax|wallet)([.-]|$)/i;
    const sensitivePath = /(?:^|[\/_-])(?:account|auth|checkout|identity|kyc|login|medical|oauth|payment|signin|tax|verify|health|banking)(?:$|[\/_-])/i;
    if (sensitiveHost.test(host) || sensitivePath.test(location.pathname)) return false;
    return true;
  }

  if (!isEligiblePage()) return;

  const counts = {
    resources: 0,
    scriptResources: 0,
    stylesheetResources: 0,
    imageResources: 0,
    fontResources: 0,
    fetchResources: 0,
    otherResources: 0,
    transferBytes: 0,
    failedResources: 0,
    scriptErrors: 0,
    unhandledRejections: 0,
    longTasks: 0,
    longTaskDurationMs: 0
  };
  const metrics = {
    ttfbMs: null,
    fcpMs: null,
    lcpMs: null,
    inpMs: null,
    cls: 0,
    domContentLoadedMs: null,
    loadMs: null
  };
  const technologies = new Set();
  const observers = [];
  const interactionDurations = new Map();
  let flushTimer = null;
  let flushed = false;
  let stopped = false;
  let storageListener = null;
  let runtimeListener = null;
  let interactionCount = 0;

  function addTechnology(name) {
    if (SAFE_TECHNOLOGIES.has(name)) technologies.add(name);
  }

  function detectTechnologies() {
    const root = document.documentElement;
    if (!root) return;
    if (root.hasAttribute('ng-version') || document.querySelector('[ng-version]')) addTechnology('angular');
    if (document.querySelector('[data-v-app], [data-vue-meta]')) addTechnology('vue');
    if (document.querySelector('[data-reactroot], [data-reactid], #__next')) addTechnology('react');
    if (document.getElementById('__NEXT_DATA__') || document.querySelector('script[src*="/_next/"]')) addTechnology('nextjs');
    if (document.getElementById('__NUXT__') || document.querySelector('script[src*="/_nuxt/"]')) addTechnology('nuxt');
    if (document.querySelector('[data-svelte-h]')) addTechnology('svelte');
    if (document.querySelector('meta[name="generator"]')) {
      const generator = document.querySelector('meta[name="generator"]').content.toLowerCase();
      for (const [needle, label] of [
        ['wordpress', 'wordpress'], ['drupal', 'drupal'], ['magento', 'magento'],
        ['webflow', 'webflow'], ['wix', 'wix'], ['squarespace', 'squarespace'],
        ['laravel', 'laravel'], ['django', 'django'], ['asp.net', 'aspnet']
      ]) if (generator.includes(needle)) addTechnology(label);
    }
    for (const script of Array.from(document.scripts).slice(0, 500)) {
      if (!script.src) continue;
      let pathname = '';
      let hostname = '';
      try {
        const parsed = new URL(script.src, location.href);
        pathname = parsed.pathname.toLowerCase();
        hostname = parsed.hostname.toLowerCase();
      } catch { continue; }
      if (hostname.includes('cdn.shopify.com') || pathname.includes('/cdn/shopify')) addTechnology('shopify');
      if (pathname.includes('/wp-content/') || pathname.includes('/wp-includes/')) addTechnology('wordpress');
      if (pathname.includes('/_next/')) addTechnology('nextjs');
      if (pathname.includes('/_nuxt/')) addTechnology('nuxt');
      if (/jquery(?:\.min)?\.js/.test(pathname)) addTechnology('jquery');
      if (pathname.includes('bootstrap')) addTechnology('bootstrap');
      if (pathname.includes('react-dom') || pathname.endsWith('/react.js') || pathname.includes('/react.production')) addTechnology('react');
      if (pathname.includes('vue.global') || pathname.includes('/vue.runtime')) addTechnology('vue');
      if (pathname.includes('angular.min') || pathname.includes('/angular.js')) addTechnology('angular');
    }
  }

  function measureNavigation() {
    const navigation = performance.getEntriesByType('navigation')[0];
    if (navigation) {
      const ttfbStart = navigation.activationStart > 0 ? navigation.activationStart : navigation.startTime;
      metrics.ttfbMs = boundedMetric(navigation.responseStart - ttfbStart, 600_000);
      metrics.domContentLoadedMs = boundedMetric(navigation.domContentLoadedEventEnd - navigation.startTime, 600_000);
      metrics.loadMs = boundedMetric(navigation.loadEventEnd - navigation.startTime, 600_000);
    }
    const paint = performance.getEntriesByType('paint').find((entry) => entry.name === 'first-contentful-paint');
    if (paint) metrics.fcpMs = boundedMetric(paint.startTime, 600_000);
    const resources = performance.getEntriesByType('resource').slice(0, MAX_RESOURCES);
    counts.resources = Math.min(MAX_RESOURCES, resources.length);
    for (const entry of resources) {
      const type = String(entry.initiatorType || '').toLowerCase();
      const key = type === 'script' ? 'scriptResources'
        : type === 'css' ? 'stylesheetResources'
          : type === 'img' || type === 'image' ? 'imageResources'
            : type === 'font' ? 'fontResources'
              : type === 'fetch' || type === 'xmlhttprequest' ? 'fetchResources'
                : 'otherResources';
      counts[key] = Math.min(MAX_RESOURCES, counts[key] + 1);
    }
    counts.transferBytes = Math.min(MAX_BYTES, resources.reduce((sum, entry) => {
      const bytes = Number.isFinite(entry.transferSize) && entry.transferSize > 0 ? entry.transferSize : 0;
      return Math.min(MAX_BYTES, sum + bytes);
    }, 0));
  }

  function boundedMetric(value, maximum) {
    return Number.isFinite(value) && value >= 0 && value <= maximum ? Math.round(value * 10) / 10 : null;
  }

  function observe(type, handler, options = {}) {
    if (typeof PerformanceObserver !== 'function') return;
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) handler(entry);
      });
      observer.observe({ type, buffered: true, ...options });
      observers.push(observer);
    } catch {
      // Unsupported entry types are expected across browser engines.
    }
  }

  observe('largest-contentful-paint', (entry) => {
    metrics.lcpMs = boundedMetric(entry.startTime, 600_000);
  });
  observe('layout-shift', (entry) => {
    if (!entry.hadRecentInput && Number.isFinite(entry.value)) {
      metrics.cls = Math.min(10, Math.round((metrics.cls + Math.max(0, entry.value)) * 10_000) / 10_000);
    }
  });
  observe('event', (entry) => {
    if (!Number.isSafeInteger(entry.interactionId) || entry.interactionId <= 0 || !Number.isFinite(entry.duration)) return;
    const duration = Math.min(600_000, Math.max(0, entry.duration));
    const hasPriorEntry = interactionDurations.has(entry.interactionId);
    const previous = interactionDurations.get(entry.interactionId) ?? 0;
    if (!hasPriorEntry) interactionCount = Math.min(100_000, interactionCount + 1);
    interactionDurations.set(entry.interactionId, Math.max(previous, duration));
    // Keep bounded in-memory state. A page can generate arbitrarily many Event Timing entries.
    if (interactionDurations.size > 1_000) {
      const smallest = [...interactionDurations.entries()].sort((a, b) => a[1] - b[1])[0];
      if (smallest) interactionDurations.delete(smallest[0]);
    }
    const sorted = [...interactionDurations.values()].sort((a, b) => b - a);
    const outliersToIgnore = Math.min(Math.floor(interactionCount / 50), Math.max(0, sorted.length - 1));
    metrics.inpMs = sorted[outliersToIgnore] ?? null;
  }, { durationThreshold: 40 });
  observe('longtask', (entry) => {
    counts.longTasks = Math.min(10_000, counts.longTasks + 1);
    counts.longTaskDurationMs = Math.min(MAX_LONG_TASK_MS, counts.longTaskDurationMs + Math.max(0, entry.duration || 0));
  });

  function onError(event) {
    if (event?.target && event.target !== globalThis) {
      counts.failedResources = Math.min(10_000, counts.failedResources + 1);
    } else {
      counts.scriptErrors = Math.min(10_000, counts.scriptErrors + 1);
    }
  }

  function onUnhandledRejection() {
    counts.unhandledRejections = Math.min(10_000, counts.unhandledRejections + 1);
  }

  globalThis.addEventListener('error', onError, true);
  globalThis.addEventListener('unhandledrejection', onUnhandledRejection, true);
  detectTechnologies();

  function disconnect() {
    for (const observer of observers) observer.disconnect();
    observers.length = 0;
    globalThis.removeEventListener('error', onError, true);
    globalThis.removeEventListener('unhandledrejection', onUnhandledRejection, true);
    if (flushTimer !== null) clearTimeout(flushTimer);
    if (storageListener && api.storage?.onChanged?.removeListener) {
      api.storage.onChanged.removeListener(storageListener);
      storageListener = null;
    }
    if (runtimeListener && api.runtime?.onMessage?.removeListener) {
      api.runtime.onMessage.removeListener(runtimeListener);
      runtimeListener = null;
    }
  }

  async function flush() {
    if (flushed || stopped) return;
    flushed = true;
    measureNavigation();
    disconnect();
    try {
      await api.runtime.sendMessage({
        type: 'site-insights:record',
        snapshot: {
          metrics: { ...metrics },
          counts: { ...counts },
          technologies: [...technologies].slice(0, 12)
        }
      });
    } catch {
      // A closed/reloaded extension context must not affect the website.
    }
  }

  function stopObservation() {
    if (stopped || flushed) return;
    stopped = true;
    disconnect();
    interactionDurations.clear();
  }

  runtimeListener = (message) => {
    if (message?.type === 'site-insights:stop') stopObservation();
  };
  api.runtime.onMessage?.addListener(runtimeListener);

  // Stop immediately when LocalCache is globally paused or this exact host is
  // paused. Content scripts can read extension-local settings but never write them.
  if (api.storage?.local?.get && api.storage?.onChanged?.addListener) {
    const shouldStopForSettings = (stored) => {
      if (!stored || stored.globalEnabled === false) return true;
      return stored.siteOverrides?.[location.hostname.toLowerCase()] === false;
    };
    storageListener = (changes, areaName) => {
      if (areaName !== 'local' || !changes?.[STATE_STORAGE_KEY]) return;
      if (shouldStopForSettings(changes[STATE_STORAGE_KEY].newValue)) stopObservation();
    };
    api.storage.onChanged.addListener(storageListener);
    Promise.resolve(api.storage.local.get(STATE_STORAGE_KEY)).then((values) => {
      if (shouldStopForSettings(values?.[STATE_STORAGE_KEY])) stopObservation();
    }).catch(() => {});
  }

  const scheduleFlush = () => {
    if (flushTimer !== null || flushed) return;
    flushTimer = setTimeout(() => { flush().catch(() => {}); }, 5_000);
  };
  if (document.readyState === 'complete') scheduleFlush();
  else globalThis.addEventListener('load', scheduleFlush, { once: true });
  // A bounded fallback covers pages that never dispatch load due to long-lived resources.
  setTimeout(() => { flush().catch(() => {}); }, 15_000);
})();
