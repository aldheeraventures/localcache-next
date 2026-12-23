import { FILTER_UPDATE_ALARM_NAME, FILTER_UPDATE_INTERVAL_DAYS } from '../shared/constants.js';

export { FILTER_UPDATE_ALARM_NAME };

const DAY_MS = 24 * 60 * 60 * 1000;

export function isEligibleForAutomaticUpdate(source) {
  return source?.enabled === true
    && source?.autoUpdate === true
    && source?.reviewStatus === 'reviewed-by-user'
    && Number.isFinite(Date.parse(source?.nextUpdateAt));
}

export function normalizeUpdateIntervalDays(value, fallback = 7) {
  return FILTER_UPDATE_INTERVAL_DAYS.includes(value) ? value : fallback;
}

export function getNextFilterUpdateTime(sources, now = Date.now()) {
  const times = (Array.isArray(sources) ? sources : [])
    .filter(isEligibleForAutomaticUpdate)
    .map((source) => Date.parse(source.nextUpdateAt))
    .filter((time) => Number.isFinite(time));
  return times.length ? Math.max(now + 60_000, Math.min(...times)) : null;
}

export function calculateNextUpdateAt(intervalDays, now = Date.now()) {
  return new Date(now + normalizeUpdateIntervalDays(intervalDays) * DAY_MS).toISOString();
}

export function calculateFailureRetryAt(source, now = Date.now()) {
  const intervalDays = normalizeUpdateIntervalDays(source?.updateIntervalDays);
  const failures = Math.max(1, Math.min(12, Number.isInteger(source?.updateFailureCount) ? source.updateFailureCount : 1));
  const backoffDays = Math.min(intervalDays, 2 ** Math.min(failures - 1, 4));
  return new Date(now + backoffDays * DAY_MS).toISOString();
}

export function getScheduledDueSources(sources, now = Date.now()) {
  return (Array.isArray(sources) ? sources : [])
    .filter(isEligibleForAutomaticUpdate)
    .filter((source) => Date.parse(source.nextUpdateAt) <= now)
    .sort((a, b) => Date.parse(a.nextUpdateAt) - Date.parse(b.nextUpdateAt) || a.id.localeCompare(b.id));
}
