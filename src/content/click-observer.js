(() => {
  if (globalThis.__localCacheNextClickObserver) return;
  globalThis.__localCacheNextClickObserver = true;

  const MAX_URL_LENGTH = 8_192;
  const extension = globalThis.browser ?? globalThis.chrome;
  if (!extension?.runtime?.sendMessage) return;

  function findAnchor(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    for (const node of path) {
      if (!node || typeof node !== 'object') continue;
      const tag = node.tagName?.toLowerCase();
      if ((tag === 'a' || tag === 'area') && node.href) return node;
    }
    return null;
  }

  function observeClick(event) {
    const expectedButton = event.type === 'auxclick' ? 1 : 0;
    if (!event.isTrusted || event.defaultPrevented || event.button !== expectedButton || event.altKey) return;

    const anchor = findAnchor(event);
    if (!anchor) return;
    // The full destination is used only for short-lived exact-click correlation.
    let destination;
    try {
      const url = new URL(anchor.href, document.baseURI);
      if (!['http:', 'https:'].includes(url.protocol) || url.href.length > MAX_URL_LENGTH) return;
      destination = url.href;
    } catch {
      return;
    }

    const intent = {
      id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      destination
    };
    extension.runtime.sendMessage({ type: 'protection:record-click-intent', intent }).catch(() => {});
  }

  document.addEventListener('click', observeClick, true);
  document.addEventListener('auxclick', observeClick, true);

  // Behaviour hints are intentionally coarse. No text, URLs, element contents,
  // IDs, classes, or remote destinations are sent or persisted.
  if (typeof window === 'undefined' || window !== window.top) return;

  const adMarker = /(?:^|[\s_-])(?:ad|ads|advert|advertisement|sponsored|sponsor|adslot|ad-container|banner-ad)(?:$|[\s_-])|adsbygoogle|doubleclick|googlesyndication|adservice/i;
  const knownAdNetwork = /(?:doubleclick\.net|googlesyndication\.com|googleadservices\.com|adnxs\.com|taboola\.com|outbrain\.com)$/i;
  const sentKinds = new Set();
  let scanTimer = null;
  let observer = null;
  let observerStopTimer = null;
  let enabledForLearning = false;

  function isVisibleEnough(element) {
    try {
      const rect = element.getBoundingClientRect();
      if (rect.width < 80 || rect.height < 24) return false;
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0.05;
    } catch { return false; }
  }

  function hasAdMarker(element) {
    const values = [
      element.getAttribute('id'), element.getAttribute('class'), element.getAttribute('aria-label'),
      element.getAttribute('data-ad'), element.getAttribute('data-ad-slot')
    ].filter(Boolean);
    return values.some((value) => adMarker.test(value.slice(0, 300)));
  }

  function recordHint(kind) {
    if (sentKinds.has(kind)) return;
    sentKinds.add(kind);
    extension.runtime.sendMessage({ type: 'learning:record-ad-hint', kind }).catch(() => {});
  }

  function scanVisibleAdHints() {
    if (!enabledForLearning || sentKinds.size >= 3 || !document.documentElement) return;
    let markedFrames = false;
    let markedContainers = false;
    let knownNetworkFrames = false;
    let nodes;
    try { nodes = document.querySelectorAll('iframe,[id],[class],[aria-label],[data-ad],[data-ad-slot]'); }
    catch { return; }
    const limit = Math.min(nodes.length, 1_800);
    for (let index = 0; index < limit; index += 1) {
      const element = nodes[index];
      if (!isVisibleEnough(element)) continue;
      const isFrame = element.tagName?.toLowerCase() === 'iframe';
      if (hasAdMarker(element)) {
        if (isFrame) markedFrames = true;
        else markedContainers = true;
      }
      if (isFrame && !knownNetworkFrames) {
        try {
          const frameUrl = new URL(element.getAttribute('src') || '', document.baseURI);
          if (knownAdNetwork.test(frameUrl.hostname)) knownNetworkFrames = true;
        } catch { /* An empty, relative or malformed frame is not a network hint. */ }
      }
      if (markedFrames && markedContainers && knownNetworkFrames) break;
    }
    if (markedFrames) recordHint('ad-marked-frame');
    if (markedContainers) recordHint('ad-marked-container');
    if (knownNetworkFrames) recordHint('known-ad-network-frame');
  }

  async function initializeAdObservation() {
    if (enabledForLearning) return;
    try {
      const result = await extension.runtime.sendMessage({ type: 'learning:observer-status' });
      if (!result?.ok || result.enabled !== true) return;
      enabledForLearning = true;
      const start = () => {
        scanVisibleAdHints();
        if (sentKinds.size >= 3 || typeof MutationObserver !== 'function' || !document.body) return;
        observer = new MutationObserver(() => {
          if (scanTimer !== null || sentKinds.size >= 3) return;
          scanTimer = setTimeout(() => {
            scanTimer = null;
            scanVisibleAdHints();
          }, 1_200);
        });
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['id', 'class', 'aria-label', 'data-ad', 'data-ad-slot'] });
        observerStopTimer = setTimeout(() => observer?.disconnect(), 20_000);
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
      else start();
    } catch { /* Learning is optional; fail closed on any observer error. */ }
  }

  initializeAdObservation();
})();
