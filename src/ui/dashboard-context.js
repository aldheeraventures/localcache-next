/** Read a validated source tab ID embedded by the extension when opening dashboard. */
export function getDashboardSourceTabId(search) {
  if (typeof search !== 'string' || search.length > 512) return null;
  try {
    const params = new URLSearchParams(search);
    const raw = params.get('sourceTabId');
    if (raw === null || !/^(0|[1-9]\d{0,14})$/.test(raw)) return null;
    const id = Number(raw);
    return Number.isSafeInteger(id) && id >= 0 ? id : null;
  } catch {
    return null;
  }
}
