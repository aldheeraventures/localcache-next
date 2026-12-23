/** Build an extension dashboard tab while preserving the website that launched it. */
export function createDashboardLaunchOptions(dashboardUrl, sourceTab) {
  const url = new URL(dashboardUrl);
  const options = { url: url.toString() };
  if (!Number.isInteger(sourceTab?.id) || sourceTab.id < 0) return options;

  try {
    const sourceUrl = new URL(sourceTab.url);
    if (!['http:', 'https:'].includes(sourceUrl.protocol)) return options;
  } catch {
    return options;
  }

  url.searchParams.set('sourceTabId', String(sourceTab.id));
  options.url = url.toString();
  options.openerTabId = sourceTab.id;
  return options;
}
