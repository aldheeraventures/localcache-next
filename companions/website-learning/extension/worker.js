function getHttpHostname(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) return '';
    return url.hostname.toLowerCase().replace(/\.$/, '');
  } catch { return ''; }
}
chrome.action.onClicked.addListener((tab) => {
  // activeTab is granted only for this explicit toolbar invocation.
  const hostname = getHttpHostname(tab?.url);
  const target = new URL('manager.html', chrome.runtime.getURL('/'));
  if (hostname) target.searchParams.set('site', hostname);
  void chrome.tabs.create({ url: target.toString() }).catch(() => undefined);
});
