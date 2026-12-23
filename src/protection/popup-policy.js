/**
 * Conservative popup destination policy.
 * Only explicit user block rules or independently confirmed duplicate targets
 * are eligible for enforcement. Unknown destinations are never auto-closed.
 */
export function normalizePopupHostname(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 2_048) return null;
  const value = input.trim();
  try {
    const url = value.includes('://') ? new URL(value) : new URL(`https://${value}`);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || url.port || url.pathname !== '/' || url.search || url.hash) return null;
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!hostname || hostname.length > 253 || hostname.includes('*') || hostname.includes('..')) return null;
    return hostname;
  } catch {
    return null;
  }
}

export function popupDomainMatches(hostname, rules = []) {
  if (typeof hostname !== 'string' || !Array.isArray(rules)) return false;
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return rules.some((rule) => {
    if (typeof rule !== 'string') return false;
    const normalizedRule = rule.toLowerCase().replace(/\.$/, '');
    return Boolean(normalizedRule) && (host === normalizedRule || host.endsWith(`.${normalizedRule}`));
  });
}

export function decidePopupAction({
  mode = 'off',
  destinationUrl,
  blockedDomains = [],
  allowedDomains = [],
  duplicateSameClick = false
} = {}) {
  if (!['off', 'observe', 'enforce'].includes(mode)) return { action: 'allow', reason: 'invalid-mode' };
  if (mode === 'off') return { action: 'allow', reason: 'protection-off' };

  let url;
  try { url = new URL(destinationUrl); }
  catch { return { action: 'allow', reason: 'unparseable-destination' }; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    return { action: 'allow', reason: 'non-web-or-credential-url' };
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (popupDomainMatches(hostname, allowedDomains)) {
    return { action: 'allow', reason: 'user-allowlist', hostname };
  }
  if (mode !== 'enforce') return { action: 'observe', reason: 'observation-only', hostname };
  if (popupDomainMatches(hostname, blockedDomains)) {
    return { action: 'close', reason: 'user-blocklist', hostname };
  }
  if (duplicateSameClick === true) {
    return { action: 'close', reason: 'confirmed-same-click-duplicate', hostname };
  }
  return { action: 'allow', reason: 'no-high-confidence-block-rule', hostname };
}
