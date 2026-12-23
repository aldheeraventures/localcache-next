/**
 * Bounded, short-lived registry of tabs created by popup/navigation events.
 * Stores tab IDs only (not URLs or browsing history) so a final destination
 * can be checked when an about:blank popup navigates to its real URL.
 */
export class PopupTargetRegistry {
  constructor({ ttlMs = 15_000, maxTargets = 256 } = {}) {
    this.ttlMs = Math.max(1_000, ttlMs);
    this.maxTargets = Math.max(1, maxTargets);
    this.targets = new Map();
  }

  add({ tabId, sourceTabId = null, timestamp = Date.now() } = {}) {
    if (!Number.isSafeInteger(tabId) || tabId < 0 || !Number.isFinite(timestamp)) return false;
    this.prune(timestamp);
    if (!this.targets.has(tabId) && this.targets.size >= this.maxTargets) {
      const oldestTabId = this.targets.keys().next().value;
      if (oldestTabId !== undefined) this.targets.delete(oldestTabId);
    }
    this.targets.delete(tabId);
    this.targets.set(tabId, {
      sourceTabId: Number.isSafeInteger(sourceTabId) && sourceTabId >= 0 ? sourceTabId : null,
      createdAt: timestamp,
      expiresAt: timestamp + this.ttlMs
    });
    return true;
  }

  get(tabId, now = Date.now()) {
    const target = this.targets.get(tabId);
    if (!target) return null;
    if (!Number.isFinite(now) || now >= target.expiresAt) {
      this.targets.delete(tabId);
      return null;
    }
    return { ...target };
  }

  remove(tabId) {
    return this.targets.delete(tabId);
  }

  prune(now = Date.now()) {
    if (!Number.isFinite(now)) return;
    for (const [tabId, target] of this.targets) {
      if (now >= target.expiresAt) this.targets.delete(tabId);
    }
  }

  clear() {
    this.targets.clear();
  }
}
