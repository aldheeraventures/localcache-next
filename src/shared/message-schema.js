import { COMMANDS, FILTER_UPDATE_INTERVAL_DAYS } from './constants.js';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function isHostname(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 253 || /[\s/:?#@*]/.test(value)) return false;
  try { return new URL(`http://${value}`).hostname === value.toLowerCase(); }
  catch { return false; }
}

function validFilterDetails(details) {
  if (!isPlainObject(details)) return false;
  const allowed = ['publisher', 'publisherUrl', 'license', 'licenseUrl'];
  if (Object.keys(details).some((key) => !allowed.includes(key))) return false;
  const limits = { publisher: 120, publisherUrl: 2_048, license: 120, licenseUrl: 2_048 };
  return Object.entries(details).every(([key, value]) => typeof value === 'string' && value.length <= limits[key]);
}

export function validateMessage(message) {
  if (!isPlainObject(message) || typeof message.type !== 'string') {
    return { ok: false, error: 'Message must be an object with a type.' };
  }

  switch (message.type) {
    case COMMANDS.GET_STATE:
      return (message.sourceTabId === undefined
        || (Number.isSafeInteger(message.sourceTabId) && message.sourceTabId >= 0))
        && Object.keys(message).every((key) => ['type', 'sourceTabId'].includes(key))
        ? { ok: true }
        : { ok: false, error: 'sourceTabId must be a non-negative safe integer.' };

    case COMMANDS.GET_ACTIVITY:
    case COMMANDS.OPEN_DASHBOARD:
    case COMMANDS.SYNC_SITE_ACCESS:
    case COMMANDS.FILTER_GET_SOURCES:
    case COMMANDS.BACKUP_EXPORT:
    case COMMANDS.INSTALL_IDENTITY_GET:
    case COMMANDS.LEARNING_GET_STATE:
    case COMMANDS.LEARNING_CLEAR:
    case COMMANDS.DOWNLOAD_QUEUE_GET:
    case COMMANDS.DOWNLOAD_OBSERVER_STATUS:
    case COMMANDS.SITE_INSIGHTS_GET:
    case COMMANDS.SITE_INSIGHTS_CLEAR:
      return Object.keys(message).length === 1
        ? { ok: true }
        : { ok: false, error: 'This command does not accept additional fields.' };

    case COMMANDS.SET_POPUP_MODE:
      return ['off', 'enforce'].includes(message.mode)
        && Object.keys(message).every((key) => ['type', 'mode'].includes(key))
        ? { ok: true } : { ok: false, error: 'Popup protection mode must be off or enforce.' };

    case COMMANDS.SET_POPUP_DOMAIN_RULE:
      return isHostname(message.hostname)
        && ['blocked', 'allowed'].includes(message.list)
        && typeof message.enabled === 'boolean'
        && Object.keys(message).every((key) => ['type', 'hostname', 'list', 'enabled'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid hostname, popup list and boolean state are required.' };

    case COMMANDS.SET_GLOBAL_ENABLED:
      return typeof message.enabled === 'boolean'
        ? { ok: true }
        : { ok: false, error: 'enabled must be a boolean.' };

    case COMMANDS.SET_PROTECTION_SCOPE:
      return ['selected-sites', 'all-sites'].includes(message.scope)
        && Object.keys(message).every((key) => ['type', 'scope'].includes(key))
        ? { ok: true } : { ok: false, error: 'Protection scope must be selected-sites or all-sites.' };

    case COMMANDS.SET_PROTECTED_SITE:
      return Number.isSafeInteger(message.sourceTabId) && message.sourceTabId >= 0
        && Object.keys(message).every((key) => ['type', 'sourceTabId'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid source website tab is required.' };

    case COMMANDS.REMOVE_PROTECTED_SITE:
      return isHostname(message.hostname)
        && Object.keys(message).every((key) => ['type', 'hostname'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid protected website hostname is required.' };

    case COMMANDS.SET_SITE_ENABLED:
      return isHostname(message.hostname)
        && typeof message.enabled === 'boolean'
        ? { ok: true }
        : { ok: false, error: 'A valid hostname and boolean enabled value are required.' };


    case COMMANDS.FILTER_ADD_SOURCE:
      return typeof message.url === 'string' && message.url.length > 0 && message.url.length <= 2_048
        && (message.name === undefined || (typeof message.name === 'string' && message.name.trim().length > 0 && message.name.length <= 80))
        && (message.details === undefined || validFilterDetails(message.details))
        && Object.keys(message).every((key) => ['type', 'url', 'name', 'details'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid HTTPS filter-source URL and optional metadata are required.' };

    case COMMANDS.FILTER_UPDATE_SOURCE:
    case COMMANDS.FILTER_REMOVE_SOURCE:
      return typeof message.id === 'string' && /^[a-f0-9-]{16,80}$/i.test(message.id)
        && Object.keys(message).every((key) => ['type', 'id'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid filter-source ID is required.' };

    case COMMANDS.FILTER_SET_SOURCE_ENABLED:
      return typeof message.id === 'string' && /^[a-f0-9-]{16,80}$/i.test(message.id)
        && typeof message.enabled === 'boolean'
        && Object.keys(message).every((key) => ['type', 'id', 'enabled'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid filter-source ID and boolean enabled value are required.' };

    case COMMANDS.FILTER_SET_SOURCE_REVIEWED:
      return typeof message.id === 'string' && /^[a-f0-9-]{16,80}$/i.test(message.id)
        && typeof message.reviewed === 'boolean'
        && Object.keys(message).every((key) => ['type', 'id', 'reviewed'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid filter-source ID and boolean review value are required.' };

    case COMMANDS.FILTER_UPDATE_SOURCE_DETAILS:
      return typeof message.id === 'string' && /^[a-f0-9-]{16,80}$/i.test(message.id)
        && validFilterDetails(message.details)
        && Object.keys(message).every((key) => ['type', 'id', 'details'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid filter-source ID and metadata details are required.' };

    case COMMANDS.FILTER_SET_SOURCE_SCHEDULE:
      return typeof message.id === 'string' && /^[a-f0-9-]{16,80}$/i.test(message.id)
        && typeof message.autoUpdate === 'boolean'
        && FILTER_UPDATE_INTERVAL_DAYS.includes(message.intervalDays)
        && Object.keys(message).every((key) => ['type', 'id', 'autoUpdate', 'intervalDays'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid source ID, automatic-update state and supported interval are required.' };

    case COMMANDS.PROTECTION_GET_MATCHED_RULES:
      return Number.isSafeInteger(message.sourceTabId) && message.sourceTabId >= 0
        && Object.keys(message).every((key) => ['type', 'sourceTabId'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid source tab ID is required for diagnostics.' };


    case COMMANDS.LEARNING_SET_SITE:
      return isHostname(message.hostname)
        && typeof message.enabled === 'boolean'
        && Object.keys(message).every((key) => ['type', 'hostname', 'enabled'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid hostname and boolean site-learning state are required.' };

    case COMMANDS.LEARNING_REMOVE_SITE:
      return isHostname(message.hostname)
        && Object.keys(message).every((key) => ['type', 'hostname'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid hostname is required.' };

    case COMMANDS.LEARNING_OBSERVER_STATUS:
      return Object.keys(message).length === 1
        ? { ok: true } : { ok: false, error: 'This observer-status command does not accept additional fields.' };

    case COMMANDS.LEARNING_RECORD_AD_HINT:
      return ['ad-marked-frame', 'ad-marked-container', 'known-ad-network-frame'].includes(message.kind)
        && Object.keys(message).every((key) => ['type', 'kind'].includes(key))
        ? { ok: true } : { ok: false, error: 'The advertisement hint category is invalid.' };

    case COMMANDS.LEARNING_REPORT_AD:
      return isHostname(message.hostname)
        && Number.isSafeInteger(message.sourceTabId) && message.sourceTabId >= 0
        && Object.keys(message).every((key) => ['type', 'hostname', 'sourceTabId'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid enrolled website tab is required to report an advertisement.' };

    case COMMANDS.LEARNING_SIGNAL_FEEDBACK: {
      const validAd = message.signalType === 'ad'
        && ['ad-marked-frame', 'ad-marked-container', 'known-ad-network-frame', 'user-reported-ad'].includes(message.kind)
        && ['confirmed-ad', 'not-ad'].includes(message.feedback);
      const validWindow = message.signalType === 'window'
        && message.kind === 'multiple-targets-one-click'
        && ['unwanted', 'intentional'].includes(message.feedback);
      return isHostname(message.hostname) && (validAd || validWindow)
        && Object.keys(message).every((key) => ['type', 'hostname', 'signalType', 'kind', 'feedback'].includes(key))
        ? { ok: true } : { ok: false, error: 'The learning feedback selection is invalid.' };
    }


    case COMMANDS.SITE_CSS_GET:
    case COMMANDS.SITE_CSS_CLEAR:
      return Number.isSafeInteger(message.sourceTabId) && message.sourceTabId >= 0
        && isHostname(message.hostname)
        && Object.keys(message).every((key) => ['type', 'sourceTabId', 'hostname'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid source website tab and hostname are required.' };

    case COMMANDS.SITE_CSS_PREVIEW:
    case COMMANDS.SITE_CSS_SAVE:
      return Number.isSafeInteger(message.sourceTabId) && message.sourceTabId >= 0
        && isHostname(message.hostname)
        && typeof message.css === 'string' && message.css.length <= 12_000
        && Object.keys(message).every((key) => ['type', 'sourceTabId', 'hostname', 'css'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid source website, hostname and bounded CSS string are required.' };

    case COMMANDS.SITE_INSIGHTS_RECORD: {
      const metrics = message.snapshot?.metrics;
      const counts = message.snapshot?.counts;
      const technologies = message.snapshot?.technologies;
      const metricLimits = { ttfbMs: 600_000, fcpMs: 600_000, lcpMs: 600_000, inpMs: 600_000, cls: 10, domContentLoadedMs: 600_000, loadMs: 600_000 };
      const countLimits = { resources: 10_000, scriptResources: 10_000, stylesheetResources: 10_000, imageResources: 10_000, fontResources: 10_000, fetchResources: 10_000, otherResources: 10_000, transferBytes: 500_000_000, failedResources: 10_000, scriptErrors: 10_000, unhandledRejections: 10_000, longTasks: 10_000, longTaskDurationMs: 600_000 };
      const knownTechnologies = new Set(['react', 'vue', 'angular', 'nextjs', 'nuxt', 'svelte', 'gatsby', 'astro', 'wordpress', 'shopify', 'drupal', 'magento', 'webflow', 'wix', 'squarespace', 'laravel', 'django', 'rails', 'aspnet', 'jquery', 'bootstrap']);
      const validMetrics = metrics && Object.keys(metrics).length === Object.keys(metricLimits).length
        && Object.entries(metricLimits).every(([key, max]) => Object.hasOwn(metrics, key)
          && (metrics[key] === null || (typeof metrics[key] === 'number' && Number.isFinite(metrics[key]) && metrics[key] >= 0 && metrics[key] <= max)));
      const validCounts = counts && Object.keys(counts).length === Object.keys(countLimits).length
        && Object.entries(countLimits).every(([key, max]) => Object.hasOwn(counts, key)
          && Number.isSafeInteger(counts[key]) && counts[key] >= 0 && counts[key] <= max);
      const validTechnologies = Array.isArray(technologies) && technologies.length <= 12
        && technologies.every((item, index) => typeof item === 'string' && knownTechnologies.has(item) && technologies.indexOf(item) === index);
      return validMetrics && validCounts && validTechnologies
        && Object.keys(message).every((key) => ['type', 'snapshot'].includes(key))
        && Object.keys(message.snapshot).every((key) => ['metrics', 'counts', 'technologies'].includes(key))
        ? { ok: true } : { ok: false, error: 'The local website-insights snapshot is invalid.' };
    }

    case COMMANDS.DOWNLOAD_QUEUE_ADD:
      return typeof message.url === 'string' && message.url.length > 0 && message.url.length <= 8_192
        && (message.allowDuplicate === undefined || typeof message.allowDuplicate === 'boolean')
        && (message.filename === undefined || (typeof message.filename === 'string' && message.filename.length <= 180))
        && Object.keys(message).every((key) => ['type', 'url', 'allowDuplicate', 'filename'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid HTTP/HTTPS URL and optional duplicate/filename choices are required.' };

    case COMMANDS.DOWNLOAD_QUEUE_REFRESH_URL:
      return typeof message.id === 'string' && /^[a-f0-9-]{16,80}$/i.test(message.id)
        && typeof message.url === 'string' && message.url.length > 0 && message.url.length <= 8_192
        && Object.keys(message).every((key) => ['type', 'id', 'url'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid queue job ID and fresh HTTP/HTTPS URL are required.' };

    case COMMANDS.DOWNLOAD_QUEUE_PAUSE:
    case COMMANDS.DOWNLOAD_QUEUE_RESUME:
    case COMMANDS.DOWNLOAD_QUEUE_NATIVE_FALLBACK:
    case COMMANDS.DOWNLOAD_QUEUE_CANCEL:
      return typeof message.id === 'string' && /^[a-f0-9-]{16,80}$/i.test(message.id)
        && Object.keys(message).every((key) => ['type', 'id'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid LocalCache download job ID is required.' };

    case COMMANDS.DOWNLOAD_QUEUE_SAVED:
      return typeof message.id === 'string' && /^[a-f0-9-]{16,80}$/i.test(message.id)
        && typeof message.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(message.sha256)
        && Object.keys(message).every((key) => ['type', 'id', 'sha256'].includes(key))
        ? { ok: true } : { ok: false, error: 'A valid job ID and verified SHA-256 value are required.' };

    case COMMANDS.DOWNLOAD_RECORD_CLICK:
      return typeof message.url === 'string' && message.url.length > 0 && message.url.length <= 8_192
        && typeof message.elementKey === 'string' && /^[a-f0-9-]{16,80}$/i.test(message.elementKey)
        && Number.isSafeInteger(message.timestamp) && message.timestamp > 0
        && Object.keys(message).every((key) => ['type', 'url', 'elementKey', 'timestamp'].includes(key))
        ? { ok: true } : { ok: false, error: 'The exact download-click intent is invalid.' };

    case COMMANDS.BACKUP_IMPORT: {
      if (!isPlainObject(message.backup)
        || !Object.keys(message).every((key) => ['type', 'backup', 'installCode'].includes(key))
        || (message.installCode !== undefined && (typeof message.installCode !== 'string' || message.installCode.trim().length < 1 || message.installCode.length > 80))) {
        return { ok: false, error: 'A LocalCache backup object and optional Install Code are required.' };
      }
      let bytes;
      try { bytes = new TextEncoder().encode(JSON.stringify(message.backup)).byteLength; }
      catch { return { ok: false, error: 'The backup payload is not valid JSON data.' }; }
      return bytes > 12 * 1024 * 1024
        ? { ok: false, error: 'The backup exceeds the 12 MB import limit.' }
        : { ok: true };
    }

    case COMMANDS.RECORD_CLICK_INTENT:
      return isPlainObject(message.intent)
        && typeof message.intent.id === 'string'
        && message.intent.id.length > 0
        && message.intent.id.length <= 80
        && typeof message.intent.destination === 'string'
        && message.intent.destination.length > 0
        && message.intent.destination.length <= 8_192
        && Object.keys(message.intent).every((key) => ['id', 'destination'].includes(key))
        ? { ok: true }
        : { ok: false, error: 'The click intent payload is invalid.' };

    default:
      return { ok: false, error: 'Unknown command.' };
  }
}
