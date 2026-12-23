const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDay(value) {
  if (typeof value !== 'string' || !DAY_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Summarize aggregate evidence without treating repeated scans on one day as
 * independent recurrence. The input contains only coarse daily counters.
 */
export function summarizeDailyEvidence(dailyObservations) {
  const byDay = new Map();
  if (Array.isArray(dailyObservations)) {
    for (const bucket of dailyObservations) {
      if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)
        || !isCalendarDay(bucket.day) || !Number.isSafeInteger(bucket.count) || bucket.count < 1) continue;
      byDay.set(bucket.day, Math.min(Number.MAX_SAFE_INTEGER, (byDay.get(bucket.day) ?? 0) + bucket.count));
    }
  }
  const days = [...byDay.keys()].sort();
  return {
    observations: days.reduce((total, day) => Math.min(Number.MAX_SAFE_INTEGER, total + byDay.get(day)), 0),
    observationDays: days.length,
    latestDay: days.at(-1) ?? null
  };
}

/**
 * Frequency wording is based on distinct calendar days, not raw counts. It is
 * descriptive only and must never be interpreted as a confidence score.
 */
export function formatEvidenceFrequency(observationDays) {
  if (!Number.isSafeInteger(observationDays) || observationDays <= 0) {
    return 'No recent evidence · review only';
  }
  if (observationDays === 1) return 'Single-day evidence · review only';
  if (observationDays === 2) return 'Observed across 2 days · review only';
  return `Recurring across ${observationDays} days · review only`;
}
