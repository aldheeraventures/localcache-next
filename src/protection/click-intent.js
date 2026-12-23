import {
  CLICK_CANDIDATE_CREATION_SKEW_MS,
  CLICK_INTENT_TTL_MS,
  MAX_OBSERVED_URLS_PER_CANDIDATE,
  MAX_POPUP_CANDIDATES,
  POPUP_CANDIDATE_TTL_MS
} from '../shared/constants.js';

export function normalizeDestination(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (url.username || url.password) return null;
    // Preserve query and fragment identity: signed sibling links must not collide.
    return url.href;
  } catch {
    return null;
  }
}

export class ClickIntentRegistry {
  constructor({
    intentTtlMs = CLICK_INTENT_TTL_MS,
    candidateTtlMs = POPUP_CANDIDATE_TTL_MS,
    candidateCreationSkewMs = CLICK_CANDIDATE_CREATION_SKEW_MS,
    maxCandidates = MAX_POPUP_CANDIDATES,
    maxObservedUrls = MAX_OBSERVED_URLS_PER_CANDIDATE,
    maxIntentsPerTab = 12,
    duplicateWindowMs = 1_200
  } = {}) {
    this.intentTtlMs = intentTtlMs;
    this.candidateTtlMs = candidateTtlMs;
    this.candidateCreationSkewMs = candidateCreationSkewMs;
    this.maxCandidates = maxCandidates;
    this.maxObservedUrls = Math.max(2, maxObservedUrls);
    this.maxIntentsPerTab = maxIntentsPerTab;
    this.duplicateWindowMs = duplicateWindowMs;
    this.intentsByTab = new Map();
    this.candidatesByTab = new Map();
    // Separate, short-lived correlation groups detect multiple tabs created by
    // one exact trusted click. They are never persisted as URLs or tab history.
    this.windowIntentsByTab = new Map();
    this.windowSignalQueue = [];
  }

  recordIntent({ tabId, frameId = 0, destination, timestamp = Date.now(), intentId, sourceHostname = null }) {
    const normalized = normalizeDestination(destination);
    if (!Number.isInteger(tabId) || tabId < 0 || !Number.isInteger(frameId) || frameId < 0
      || !normalized || !Number.isFinite(timestamp)) return false;

    this.prune(timestamp);
    const list = this.intentsByTab.get(tabId) ?? [];
    list.push({ tabId, frameId, destination: normalized, timestamp, intentId });
    this.intentsByTab.set(tabId, list.slice(-this.maxIntentsPerTab));

    const windowList = this.windowIntentsByTab.get(tabId) ?? [];
    const group = {
      tabId, frameId, destination: normalized, timestamp,
      expiresAt: timestamp + this.duplicateWindowMs,
      sourceHostname: typeof sourceHostname === 'string' ? sourceHostname.toLowerCase() : null,
      candidateTabIds: new Set(), exactTargetSeen: false, exactTargetTabId: null, duplicateTargetTabIds: new Set(),
      pending: false, detectedAt: null, reported: false, ambiguous: false
    };
    for (const previous of windowList) {
      if (previous.frameId === frameId && Math.abs(timestamp - previous.timestamp) <= this.duplicateWindowMs) {
        previous.ambiguous = true;
        group.ambiguous = true;
      }
    }
    windowList.push(group);
    this.windowIntentsByTab.set(tabId, windowList.slice(-this.maxIntentsPerTab));

    // A tab can navigate before the content-script message reaches the worker.
    // Re-check already observed URLs against this one exact click intent.
    for (const candidate of this.candidatesByTab.values()) {
      if (candidate.openerTabId !== tabId) continue;
      this.tryMatchCandidate(candidate, timestamp);
      this.associateWindowCandidate(candidate, timestamp);
    }
    return true;
  }

  registerCandidate({ tabId, openerTabId, openerFrameId, initialUrl, timestamp = Date.now() }) {
    if (!Number.isInteger(tabId) || tabId < 0 || !Number.isFinite(timestamp)) return null;
    const existing = this.candidatesByTab.get(tabId);
    if (existing && timestamp >= existing.expiresAt) this.candidatesByTab.delete(tabId);
    const current = this.candidatesByTab.get(tabId);
    if (current) {
      this.rememberObservedUrl(current, initialUrl);
      if (Number.isInteger(openerTabId)) current.openerTabId = openerTabId;
      if (Number.isInteger(openerFrameId)) current.openerFrameId = openerFrameId;
      this.tryMatchCandidate(current, timestamp);
      this.associateWindowCandidate(current, timestamp);
      return current;
    }

    this.prune(timestamp);
    if (this.candidatesByTab.size >= this.maxCandidates) this.evictOldestCandidate();

    const candidate = {
      tabId,
      openerTabId: Number.isInteger(openerTabId) ? openerTabId : null,
      openerFrameId: Number.isInteger(openerFrameId) ? openerFrameId : null,
      initialUrl: normalizeDestination(initialUrl),
      observedUrls: new Set(),
      trusted: false,
      intentId: null,
      createdAt: timestamp,
      expiresAt: timestamp + this.candidateTtlMs
    };
    this.rememberObservedUrl(candidate, initialUrl);
    this.candidatesByTab.set(tabId, candidate);
    this.tryMatchCandidate(candidate, timestamp);
    this.associateWindowCandidate(candidate, timestamp);
    return candidate;
  }

  observeNavigation({ tabId, url, timestamp = Date.now() }) {
    const candidate = this.candidatesByTab.get(tabId);
    if (!candidate) return false;
    if (timestamp >= candidate.expiresAt) {
      this.candidatesByTab.delete(tabId);
      return false;
    }
    this.rememberObservedUrl(candidate, url);
    this.tryMatchCandidate(candidate, timestamp);
    this.associateWindowCandidate(candidate, timestamp);
    return candidate.trusted;
  }

  isSensitiveWindowTarget(rawUrl) {
    try {
      const url = new URL(rawUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return true;
      const sensitive = /(?:^|[.-])(account|accounts|auth|bank|banking|checkout|health|identity|kyc|medical|payment|payments|signin|tax|wallet)(?:[.-]|$)/i;
      const sensitivePath = /(?:^|[\/_-])(?:account|auth|checkout|identity|kyc|login|medical|oauth|payment|signin|tax|verify|health|banking)(?:$|[\/_-])/i;
      return sensitive.test(url.hostname) || sensitivePath.test(url.pathname);
    } catch { return true; }
  }

  associateWindowCandidate(candidate, now = Date.now()) {
    if (!candidate || candidate.openerTabId === null || candidate.openerFrameId === null) return;
    const groups = this.windowIntentsByTab.get(candidate.openerTabId) ?? [];
    const eligible = groups.filter((group) => !group.reported && now < group.expiresAt
      && group.frameId === candidate.openerFrameId
      && candidate.createdAt >= group.timestamp - this.candidateCreationSkewMs
      && candidate.createdAt <= group.expiresAt);
    if (eligible.length !== 1) {
      if (eligible.length > 1) eligible.forEach((group) => { group.ambiguous = true; });
      return;
    }
    const group = eligible[0];
    if (group.ambiguous || !group.sourceHostname || this.isSensitiveWindowTarget(group.destination)) return;
    const observed = [...candidate.observedUrls];
    if (!observed.length || observed.some((url) => this.isSensitiveWindowTarget(url))) return;
    group.candidateTabIds.add(candidate.tabId);
    if (candidate.observedUrls.has(group.destination)) {
      if (!group.exactTargetSeen) {
        group.exactTargetSeen = true;
        group.exactTargetTabId = candidate.tabId;
      } else if (candidate.tabId !== group.exactTargetTabId) {
        // Only identical, exact destination duplicates are eligible for the
        // future enforcement path. Different destinations may be intentional.
        group.duplicateTargetTabIds.add(candidate.tabId);
      }
    }
    if (group.exactTargetSeen && group.candidateTabIds.size >= 2 && !group.reported) {
      // Wait for the correlation window to close before recording. A second
      // click in the same opener/frame window can still make this evidence
      // ambiguous, so an early signal would be premature.
      group.pending = true;
      group.detectedAt ??= now;
    }
  }

  drainWindowSignals(now = Date.now()) {
    this.prune(now);
    const pending = this.windowSignalQueue.slice();
    this.windowSignalQueue.length = 0;
    return pending;
  }

  removeCandidate(tabId) {
    this.candidatesByTab.delete(tabId);
    for (const groups of this.windowIntentsByTab.values()) {
      for (const group of groups) {
        group.candidateTabIds.delete(tabId);
        group.duplicateTargetTabIds.delete(tabId);
        if (group.exactTargetTabId === tabId) {
          group.exactTargetTabId = null;
          group.exactTargetSeen = false;
        }
      }
    }
  }

  rememberObservedUrl(candidate, rawUrl) {
    const normalized = normalizeDestination(rawUrl);
    if (!normalized || candidate.observedUrls.has(normalized)) return;
    if (candidate.observedUrls.size >= this.maxObservedUrls) {
      const oldestEvictable = [...candidate.observedUrls].find((url) => url !== candidate.initialUrl);
      if (oldestEvictable) candidate.observedUrls.delete(oldestEvictable);
      else return;
    }
    candidate.observedUrls.add(normalized);
  }

  tryMatchCandidate(candidate, now = Date.now()) {
    if (!candidate || candidate.trusted || candidate.openerTabId === null
      || candidate.openerFrameId === null || now >= candidate.expiresAt) {
      return Boolean(candidate?.trusted);
    }

    const intents = this.intentsByTab.get(candidate.openerTabId) ?? [];
    for (let index = 0; index < intents.length; index += 1) {
      const intent = intents[index];
      if (candidate.openerFrameId !== intent.frameId) continue;
      if (now < intent.timestamp || now - intent.timestamp > this.intentTtlMs) continue;
      // A pre-existing tab must not become trusted just because its opener later
      // clicks a link with the same URL. A small allowance covers event ordering.
      if (candidate.createdAt < intent.timestamp - this.candidateCreationSkewMs) continue;
      if (!candidate.observedUrls.has(intent.destination)) continue;

      candidate.trusted = true;
      candidate.intentId = intent.intentId ?? null;
      // One physical click authorizes one candidate, not every tab that happens
      // to open the same URL during the short intent window.
      intents.splice(index, 1);
      if (intents.length) this.intentsByTab.set(candidate.openerTabId, intents);
      else this.intentsByTab.delete(candidate.openerTabId);
      return true;
    }
    return false;
  }

  evictOldestCandidate() {
    let oldestTabId = null;
    let oldestCreatedAt = Infinity;
    for (const [tabId, candidate] of this.candidatesByTab) {
      if (candidate.createdAt < oldestCreatedAt) {
        oldestCreatedAt = candidate.createdAt;
        oldestTabId = tabId;
      }
    }
    if (oldestTabId !== null) this.candidatesByTab.delete(oldestTabId);
  }

  getCandidate(tabId) {
    return this.candidatesByTab.get(tabId) ?? null;
  }

  prune(now = Date.now()) {
    for (const [tabId, candidate] of this.candidatesByTab) {
      if (candidate.expiresAt < now) this.candidatesByTab.delete(tabId);
    }
    for (const [tabId, intents] of this.intentsByTab) {
      const fresh = intents.filter((intent) => now >= intent.timestamp && now - intent.timestamp <= this.intentTtlMs);
      if (fresh.length) this.intentsByTab.set(tabId, fresh);
      else this.intentsByTab.delete(tabId);
    }
    for (const [tabId, groups] of this.windowIntentsByTab) {
      const fresh = [];
      for (const group of groups) {
        if (now >= group.expiresAt) {
          if (group.pending && !group.ambiguous && !group.reported
            && group.exactTargetSeen && group.candidateTabIds.size >= 2 && group.sourceHostname) {
            group.reported = true;
            this.windowSignalQueue.push({
              sourceHostname: group.sourceHostname,
              targetCount: Math.min(10, group.candidateTabIds.size),
              duplicateTargetTabIds: [...group.duplicateTargetTabIds],
              exactTargetTabId: group.exactTargetTabId,
              duplicateDestination: group.destination,
              timestamp: group.detectedAt ?? group.timestamp
            });
          }
        } else {
          fresh.push(group);
        }
      }
      if (fresh.length) this.windowIntentsByTab.set(tabId, fresh);
      else this.windowIntentsByTab.delete(tabId);
    }
  }
}
