(() => {
  if (globalThis.__localCacheNextDownloadClickObserver) return;
  globalThis.__localCacheNextDownloadClickObserver = true;

  const extension = globalThis.browser ?? globalThis.chrome;
  if (!extension?.runtime?.sendMessage || typeof window === 'undefined' || window !== window.top) return;

  const MAX_URL_LENGTH = 8_192;
  let interceptionEnabled = false;
  const elementKeys = new WeakMap();
  const DOWNLOAD_EXTENSION = /\.(?:zip|rar|7z|tar|gz|bz2|xz|pdf|doc|docx|xls|xlsx|ppt|pptx|apk|aab|exe|msi|dmg|pkg|iso|img|mp3|wav|mp4|m4v|mov|avi|csv|json|xml|txt|epub|torrent)$/i;

  function findAnchor(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    for (const node of path) {
      if (!node || typeof node !== 'object') continue;
      const tag = node.tagName?.toLowerCase();
      if ((tag === 'a' || tag === 'area') && node.href) return node;
    }
    return null;
  }

  function observeDownloadClick(event) {
    if (!interceptionEnabled) return;
    // Modified, middle, scripted and prevented clicks are deliberately outside
    // this engine's provenance model. The browser keeps its default behavior.
    if (!event.isTrusted || event.defaultPrevented || event.type !== 'click' || event.button !== 0
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const anchor = findAnchor(event);
    if (!anchor || (anchor.target && anchor.target.toLowerCase() !== '_self')) return;

    let destination;
    try {
      const url = new URL(anchor.href, document.baseURI);
      if (!['http:', 'https:'].includes(url.protocol) || url.href.length > MAX_URL_LENGTH) return;
      destination = url.href;
    } catch { return; }

    let candidate = anchor.hasAttribute('download');
    if (!candidate) candidate = DOWNLOAD_EXTENSION.test(new URL(destination).pathname);
    if (!candidate) return;

    let elementKey = elementKeys.get(anchor);
    if (!elementKey) {
      elementKey = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      elementKeys.set(anchor, elementKey);
    }
    extension.runtime.sendMessage({ type: 'download:record-click', url: destination, elementKey, timestamp: Date.now() }).catch(() => {});
  }

  document.addEventListener('click', observeDownloadClick, true);
  extension.runtime.onMessage?.addListener?.((message) => {
    if (message?.type === 'download:observer-state' && typeof message.enabled === 'boolean') {
      interceptionEnabled = message.enabled;
    }
  });
  extension.runtime.sendMessage({ type: 'download:observer-status' }).then((result) => {
    interceptionEnabled = result?.ok === true && result.enabled === true;
  }).catch(() => { interceptionEnabled = false; });
})();
