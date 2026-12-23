import { summarizeDailyEvidence, formatEvidenceFrequency } from './evidence-summary.js';
import { isValidHostname } from './state-store.js';

export const MAX_LEARNING_BRIEFING_ITEMS = 20;
export const LEARNING_BRIEFING_LOOKBACK_DAYS = 7;

const AD_LABELS = Object.freeze({
  'ad-marked-frame': 'Ad-marked frame',
  'ad-marked-container': 'Ad-marked page container',
  'known-ad-network-frame': 'Known ad-network frame',
  'user-reported-ad': 'Ad reported by you'
});
const WINDOW_KIND = 'multiple-targets-one-click';

function localDayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function shiftDay(day, offset) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function isCalendarDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function countInRange(buckets, startDay, endDay) {
  if (!Array.isArray(buckets)) return 0;
  return buckets.reduce((total, bucket) => {
    if (!bucket || typeof bucket !== 'object' || !isCalendarDay(bucket.day)
      || bucket.day < startDay || bucket.day > endDay
      || !Number.isSafeInteger(bucket.count) || bucket.count < 1) return total;
    return Math.min(Number.MAX_SAFE_INTEGER, total + bucket.count);
  }, 0);
}

function signalDisposition(type, feedback) {
  if (type === 'ad') {
    if (feedback === 'not-ad') return 'dismissed';
    if (feedback === 'confirmed-ad') return 'user-confirmed';
    return 'needs-feedback';
  }
  if (feedback === 'intentional') return 'dismissed';
  if (feedback === 'unwanted') return 'user-confirmed';
  return 'needs-feedback';
}

function signalTitle(type, signal) {
  return type === 'ad'
    ? AD_LABELS[signal.kind] ?? 'Advertisement signal'
    : 'Multiple tabs from one click';
}

function suggestedNextStep(type, disposition) {
  if (type === 'ad' && disposition === 'needs-feedback') {
    return 'Review this ad-like clue and tell LocalCache whether it was genuinely unwanted.';
  }
  if (type === 'ad' && disposition === 'user-confirmed') {
    return 'Consider inspecting existing site-scoped filters. LocalCache has not created or enabled a new rule.';
  }
  if (type === 'window' && disposition === 'needs-feedback') {
    return 'Review whether the extra tabs were intentional, such as a download, sign-in or payment flow.';
  }
  if (type === 'window' && disposition === 'user-confirmed') {
    return 'Keep this site-specific pattern flagged for future policy review. LocalCache has not closed or suppressed any tabs.';
  }
  return '';
}

/**
 * Build a local, derived briefing from already-encrypted learning records.
 * This function never writes data, changes feedback or applies protection rules.
 */
export function buildLearningBriefing(learning, now = new Date()) {
  const date = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date();
  const today = localDayKey(date);
  const startDay = shiftDay(today, -(LEARNING_BRIEFING_LOOKBACK_DAYS - 1));
  const sites = Array.isArray(learning?.sites) ? learning.sites : [];
  const recommendations = [];
  let signalsTracked = 0;
  let needsFeedback = 0;
  let userConfirmed = 0;
  let dismissed = 0;
  let recurringSignals = 0;
  let navigationObservationsLast7Days = 0;
  let enabledSites = 0;
  let pausedSites = 0;

  for (const site of sites) {
    if (!site || typeof site !== 'object' || !isValidHostname(site.hostname)) continue;
    if (site.enabled === true) enabledSites += 1;
    else pausedSites += 1;
    navigationObservationsLast7Days = Math.min(
      Number.MAX_SAFE_INTEGER,
      navigationObservationsLast7Days + countInRange(site.dailyVisits, startDay, today)
    );

    const groups = [
      ['ad', Array.isArray(site.adSignals) ? site.adSignals : []],
      ['window', Array.isArray(site.windowSignals) ? site.windowSignals : []]
    ];
    for (const [type, signals] of groups) {
      for (const signal of signals) {
        if (!signal || typeof signal !== 'object') continue;
        const evidence = summarizeDailyEvidence(signal.dailyObservations);
        if (evidence.observations <= 0) continue;
        signalsTracked += 1;
        if (evidence.observationDays >= 3) recurringSignals += 1;

        const disposition = signalDisposition(type, signal.feedback);
        if (disposition === 'dismissed') {
          dismissed += 1;
          continue;
        }
        if (disposition === 'user-confirmed') userConfirmed += 1;
        else needsFeedback += 1;

        recommendations.push({
          hostname: site.hostname,
          type,
          kind: signal.kind,
          title: signalTitle(type, signal),
          disposition,
          feedback: signal.feedback === 'unreviewed' ? 'unreviewed' : signal.feedback,
          observations: evidence.observations,
          observationDays: evidence.observationDays,
          latestDay: evidence.latestDay,
          frequency: formatEvidenceFrequency(evidence.observationDays),
          nextStep: suggestedNextStep(type, disposition)
        });
      }
    }
  }

  recommendations.sort((a, b) => {
    if (a.disposition !== b.disposition) return a.disposition === 'needs-feedback' ? -1 : 1;
    if (a.observationDays !== b.observationDays) return b.observationDays - a.observationDays;
    if (a.latestDay !== b.latestDay) return String(b.latestDay).localeCompare(String(a.latestDay));
    return a.hostname.localeCompare(b.hostname) || a.title.localeCompare(b.title);
  });

  return {
    generatedDay: today,
    windowStartDay: startDay,
    lookbackDays: LEARNING_BRIEFING_LOOKBACK_DAYS,
    learningEnabled: learning?.enabled === true,
    enabledSites,
    pausedSites,
    navigationObservationsLast7Days,
    signalsTracked,
    needsFeedback,
    userConfirmed,
    dismissed,
    recurringSignals,
    recommendationCount: recommendations.length,
    recommendations: recommendations.slice(0, MAX_LEARNING_BRIEFING_ITEMS),
    omittedRecommendations: Math.max(0, recommendations.length - MAX_LEARNING_BRIEFING_ITEMS),
    automaticActionsApplied: 0
  };
}
