/** Register optional navigation listeners synchronously during worker startup. */
export function attachNavigationEventListeners(webNavigation, handlers) {
  const createdTarget = webNavigation?.onCreatedNavigationTarget;
  const committed = webNavigation?.onCommitted;
  if (typeof createdTarget?.addListener !== 'function') return false;

  let createdAttached = false;
  try {
    createdTarget.addListener(handlers.onCreatedNavigationTarget);
    createdAttached = true;
    // onCommitted is useful for redirect/learning observations, but it is not a
    // prerequisite for popup target detection. Browser adapters may expose a
    // narrower navigation event set.
    if (typeof committed?.addListener === 'function') committed.addListener(handlers.onCommitted);
    return true;
  } catch {
    if (createdAttached) {
      try { createdTarget.removeListener?.(handlers.onCreatedNavigationTarget); } catch { /* permission unavailable */ }
    }
    try { committed?.removeListener?.(handlers.onCommitted); } catch { /* permission unavailable */ }
    return false;
  }
}

export function detachNavigationEventListeners(webNavigation, handlers) {
  try { webNavigation?.onCreatedNavigationTarget?.removeListener?.(handlers.onCreatedNavigationTarget); } catch { /* permission may have been revoked */ }
  try { webNavigation?.onCommitted?.removeListener?.(handlers.onCommitted); } catch { /* permission may have been revoked */ }
}
