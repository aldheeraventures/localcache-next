export const APP_NAME = 'LocalCache Next';
export const APP_VERSION = '1.0.0';
export const STATE_KEY = 'localcache.next.state.v1';
export const STATE_SCHEMA_VERSION = 3;
export const DOWNLOAD_SETTINGS_KEY = 'localcache.next.download-settings.v1';
export const DOWNLOAD_QUEUE_ALARM_NAME = 'localcache-next-download-queue-recovery';
export const CLICK_INTENT_TTL_MS = 2_500;
export const POPUP_CANDIDATE_TTL_MS = 8_000;
export const CLICK_CANDIDATE_CREATION_SKEW_MS = 250;
export const MAX_POPUP_CANDIDATES = 256;
export const MAX_OBSERVED_URLS_PER_CANDIDATE = 24;
export const MAX_ACTIVITY_ITEMS = 100;
export const MAX_PROTECTED_SITES = 20;
export const MAX_POPUP_DOMAIN_RULES = 50;
export const DUPLICATE_POPUP_REVIEW_DELAY_MS = 1_250;
export const DYNAMIC_BUILTIN_RULE_ID_BASE = 1_300_000;
export const DYNAMIC_BUILTIN_RULESET_STRIDE = 1_000;
export const DYNAMIC_BUILTIN_RULE_ID_RANGE = 10_000;
export const FILTER_UPDATE_ALARM_NAME = 'localcache-next.filter-source-updates';
export const FILTER_UPDATE_INTERVAL_DAYS = Object.freeze([1, 3, 7, 14, 30]);
export const MAX_SITE_BYPASS_RULES = 256;
export const SITE_BYPASS_RULE_ID_BASE = 1_000_000;
export const SITE_BYPASS_RULE_ID_RANGE = 100_000;
export const SITE_BYPASS_PRIORITY = 1_000;

export const PROTECTION_RULESETS = Object.freeze({
  adsAndTrackers: Object.freeze({
    id: 'ruleset_ads_trackers',
    name: 'Ads & trackers',
    ruleCount: 12,
    blockRuleCount: 10,
    exceptionRuleCount: 2
  }),
  cryptominers: Object.freeze({
    id: 'ruleset_cryptominers',
    name: 'Cryptominer protection',
    ruleCount: 57,
    blockRuleCount: 57,
    exceptionRuleCount: 0
  })
});

export const COMMANDS = Object.freeze({
  GET_STATE: 'state:get',
  SET_GLOBAL_ENABLED: 'state:set-global-enabled',
  SET_POPUP_MODE: 'popup:set-mode',
  SET_POPUP_DOMAIN_RULE: 'popup:set-domain-rule',
  ENABLE_RECOMMENDED_SETUP: 'setup:enable-recommended',
  SET_SITE_ENABLED: 'state:set-site-enabled',
  RECORD_CLICK_INTENT: 'protection:record-click-intent',
  GET_ACTIVITY: 'activity:get',
  OPEN_DASHBOARD: 'ui:open-dashboard',
  SYNC_SITE_ACCESS: 'permissions:sync-site-access',
  SET_PROTECTION_CATEGORY: 'protection:set-category',
  SET_PROTECTION_SCOPE: 'protection:set-scope',
  SET_PROTECTED_SITE: 'protection:set-protected-site',
  REMOVE_PROTECTED_SITE: 'protection:remove-protected-site',
  FILTER_GET_SOURCES: 'filters:get-sources',
  FILTER_ADD_SOURCE: 'filters:add-source',
  FILTER_UPDATE_SOURCE: 'filters:update-source',
  FILTER_SET_SOURCE_ENABLED: 'filters:set-source-enabled',
  FILTER_SET_SOURCE_REVIEWED: 'filters:set-source-reviewed',
  FILTER_UPDATE_SOURCE_DETAILS: 'filters:update-source-details',
  FILTER_REMOVE_SOURCE: 'filters:remove-source',
  FILTER_SET_SOURCE_SCHEDULE: 'filters:set-source-schedule',
  PROTECTION_GET_MATCHED_RULES: 'protection:get-matched-rules',
  BACKUP_EXPORT: 'backup:export',
  BACKUP_IMPORT: 'backup:import',
  INSTALL_IDENTITY_GET: 'identity:get-install-code',
  LEARNING_GET_STATE: 'learning:get-state',
  LEARNING_SET_ENABLED: 'learning:set-enabled',
  LEARNING_SET_AUTO_ENROLL: 'learning:set-auto-enroll',
  LEARNING_SET_SITE: 'learning:set-site',
  LEARNING_REMOVE_SITE: 'learning:remove-site',
  LEARNING_CLEAR: 'learning:clear',
  LEARNING_OBSERVER_STATUS: 'learning:observer-status',
  LEARNING_RECORD_AD_HINT: 'learning:record-ad-hint',
  LEARNING_REPORT_AD: 'learning:report-ad',
  LEARNING_SIGNAL_FEEDBACK: 'learning:signal-feedback',
  DOWNLOAD_QUEUE_GET: 'download:queue-get',
  DOWNLOAD_QUEUE_ADD: 'download:queue-add',
  DOWNLOAD_QUEUE_REFRESH_URL: 'download:queue-refresh-url',
  DOWNLOAD_QUEUE_PAUSE: 'download:queue-pause',
  DOWNLOAD_QUEUE_RESUME: 'download:queue-resume',
  DOWNLOAD_QUEUE_NATIVE_FALLBACK: 'download:queue-native-fallback',
  DOWNLOAD_QUEUE_CANCEL: 'download:queue-cancel',
  DOWNLOAD_QUEUE_SAVED: 'download:queue-saved',
  DOWNLOAD_INTERCEPTION_SET: 'download:interception-set',
  DOWNLOAD_RECORD_CLICK: 'download:record-click',
  DOWNLOAD_OBSERVER_STATUS: 'download:observer-status'
});

export function createDefaultState() {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    globalEnabled: true,
    siteOverrides: {},
    protectedSites: [],
    preferences: {
      popupProtectionMode: 'observe',
      popupBlockedDomains: [],
      popupAllowedDomains: [],
      protectionScope: 'selected-sites',
      adAndTrackerProtection: false,
      cryptominerProtection: false,
      smartCache: false,
      optimizationMode: 'automatic'
    },
    activity: [],
    updatedAt: new Date().toISOString()
  };
}
