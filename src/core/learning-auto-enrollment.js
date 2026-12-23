import { isValidHostname } from './state-store.js';
import { MAX_LEARNING_SITES, isSensitiveLearningHostname, shouldExcludeLearningUrl } from './learning-store.js';

const LOCAL_OR_RESERVED_SUFFIXES = Object.freeze([
  '.localhost', '.local', '.internal', '.lan', '.home', '.home.arpa',
  '.test', '.example', '.invalid', '.arpa', '.corp', '.intranet', '.private', '.onion'
]);

function isLocalOrNonPublicHostname(hostname) {
  const value = hostname.toLowerCase();
  if (value === 'localhost' || !value.includes('.')) return true;
  if (value.includes(':') || /^\d+(?:\.\d+){3}$/.test(value)) return true;
  return LOCAL_OR_RESERVED_SUFFIXES.some((suffix) => value.endsWith(suffix));
}

/**
 * Return the exact hostname to auto-enroll, or null when any consent, privacy,
 * eligibility, existing-site, or capacity condition is not satisfied.
 * Only a normal, active, top-level HTTP(S) visit can create an enrollment.
 */
export function getAutoEnrollmentHostname({ learning, url, incognito, tabActive }) {
  if (incognito !== false || tabActive !== true || learning?.enabled !== true || learning?.autoEnroll !== true) return null;
  if (typeof url !== 'string' || shouldExcludeLearningUrl(url)) return null;

  let parsed;
  try { parsed = new URL(url); }
  catch { return null; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;

  const hostname = parsed.hostname.toLowerCase();
  if (!isValidHostname(hostname) || isSensitiveLearningHostname(hostname) || isLocalOrNonPublicHostname(hostname)) return null;
  if (!Array.isArray(learning.sites) || learning.sites.length >= MAX_LEARNING_SITES) return null;
  // Existing paused sites are intentionally not re-enabled by auto-enrollment.
  if (learning.sites.some((site) => site?.hostname === hostname)) return null;
  return hostname;
}
