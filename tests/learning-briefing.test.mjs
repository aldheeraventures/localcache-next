import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLearningBriefing,
  MAX_LEARNING_BRIEFING_ITEMS,
  LEARNING_BRIEFING_LOOKBACK_DAYS
} from '../src/core/learning-briefing.js';

function signal(kind, feedback, dailyObservations, extra = {}) {
  return { kind, feedback, dailyObservations, ...extra };
}

function site(hostname, { enabled = true, dailyVisits = [], adSignals = [], windowSignals = [] } = {}) {
  return { hostname, enabled, dailyVisits, adSignals, windowSignals };
}

const day = (value, count = 1) => ({ day: value, count });

test('briefing automatically summarizes the last seven days without writing or changing learning state', () => {
  const learning = {
    enabled: true,
    sites: [site('example.com', {
      dailyVisits: [day('2026-12-16', 2), day('2026-12-17', 3), day('2026-12-23', 4), day('2026-12-01', 99)],
      adSignals: [signal('ad-marked-frame', 'unreviewed', [day('2026-12-23', 4)])]
    })]
  };
  const before = structuredClone(learning);
  const briefing = buildLearningBriefing(learning, new Date('2026-12-23T18:00:00.000Z'));

  assert.equal(briefing.generatedDay, '2026-12-23');
  assert.equal(briefing.windowStartDay, '2026-12-17');
  assert.equal(briefing.lookbackDays, LEARNING_BRIEFING_LOOKBACK_DAYS);
  assert.equal(briefing.navigationObservationsLast7Days, 7);
  assert.equal(briefing.signalsTracked, 1);
  assert.equal(briefing.needsFeedback, 1);
  assert.equal(briefing.recommendationCount, 1);
  assert.equal(briefing.recommendations[0].frequency, 'Single-day evidence · review only');
  assert.equal(briefing.automaticActionsApplied, 0);
  assert.deepEqual(learning, before);
});

test('unreviewed ad and multi-tab signals are automatically placed in the feedback queue', () => {
  const briefing = buildLearningBriefing({ enabled: true, sites: [site('example.com', {
    adSignals: [signal('ad-marked-container', 'unreviewed', [day('2026-12-21', 2), day('2026-12-23', 1)])],
    windowSignals: [signal('multiple-targets-one-click', 'unreviewed', [day('2026-12-23', 1)], { maxTargets: 2 })]
  })] }, new Date('2026-12-23T12:00:00'));

  assert.equal(briefing.needsFeedback, 2);
  assert.equal(briefing.userConfirmed, 0);
  assert.equal(briefing.recommendations.length, 2);
  assert.ok(briefing.recommendations.every((item) => item.disposition === 'needs-feedback'));
  assert.ok(briefing.recommendations.every((item) => item.nextStep.length > 0));
});

test('user-confirmed ad and unwanted multi-tab patterns get review suggestions but no action', () => {
  const briefing = buildLearningBriefing({ enabled: true, sites: [site('example.org', {
    adSignals: [signal('user-reported-ad', 'confirmed-ad', [day('2026-12-21'), day('2026-12-22'), day('2026-12-23')])],
    windowSignals: [signal('multiple-targets-one-click', 'unwanted', [day('2026-12-22'), day('2026-12-23')], { maxTargets: 3 })]
  })] }, new Date('2026-12-23T12:00:00'));

  assert.equal(briefing.userConfirmed, 2);
  assert.equal(briefing.recurringSignals, 1);
  assert.ok(briefing.recommendations.every((item) => item.disposition === 'user-confirmed'));
  assert.ok(briefing.recommendations.every((item) => /not|no/i.test(item.nextStep)));
  assert.equal(briefing.automaticActionsApplied, 0);
});

test('not-ad and intentional feedback suppresses unnecessary review suggestions', () => {
  const briefing = buildLearningBriefing({ enabled: true, sites: [site('example.net', {
    adSignals: [signal('ad-marked-frame', 'not-ad', [day('2026-12-23', 8)])],
    windowSignals: [signal('multiple-targets-one-click', 'intentional', [day('2026-12-23', 2)], { maxTargets: 2 })]
  })] }, new Date('2026-12-23T12:00:00'));

  assert.equal(briefing.dismissed, 2);
  assert.equal(briefing.needsFeedback, 0);
  assert.equal(briefing.userConfirmed, 0);
  assert.equal(briefing.recommendationCount, 0);
});

test('same-day repeated scans are not treated as recurring', () => {
  const briefing = buildLearningBriefing({ enabled: true, sites: [site('same-day.example', {
    adSignals: [signal('ad-marked-frame', 'unreviewed', [day('2026-12-23', 50)])]
  })] }, new Date('2026-12-23T12:00:00'));

  assert.equal(briefing.recommendations[0].observations, 50);
  assert.equal(briefing.recommendations[0].observationDays, 1);
  assert.equal(briefing.recurringSignals, 0);
  assert.equal(briefing.recommendations[0].frequency, 'Single-day evidence · review only');
});

test('paused sites remain summarized but are counted separately from active sites', () => {
  const briefing = buildLearningBriefing({ enabled: false, sites: [
    site('active.example', { enabled: true, adSignals: [signal('ad-marked-frame', 'unreviewed', [day('2026-12-23')])] }),
    site('paused.example', { enabled: false, windowSignals: [signal('multiple-targets-one-click', 'unreviewed', [day('2026-12-23')], { maxTargets: 2 })] })
  ] }, new Date('2026-12-23T12:00:00'));

  assert.equal(briefing.learningEnabled, false);
  assert.equal(briefing.enabledSites, 1);
  assert.equal(briefing.pausedSites, 1);
  assert.equal(briefing.needsFeedback, 2);
});

test('briefing is bounded and malformed hostnames are ignored', () => {
  const sites = Array.from({ length: 25 }, (_, index) => site(`site${index}.example`, {
    adSignals: [signal('ad-marked-frame', 'unreviewed', [day('2026-12-23')])]
  }));
  sites.push(site('https://not-a-host.example/path', {
    adSignals: [signal('ad-marked-frame', 'unreviewed', [day('2026-12-23')])]
  }));
  const briefing = buildLearningBriefing({ enabled: true, sites }, new Date('2026-12-23T12:00:00'));

  assert.equal(briefing.recommendationCount, 25);
  assert.equal(briefing.recommendations.length, MAX_LEARNING_BRIEFING_ITEMS);
  assert.equal(briefing.omittedRecommendations, 5);
  assert.ok(briefing.recommendations.every((item) => !item.hostname.includes('://')));
});
