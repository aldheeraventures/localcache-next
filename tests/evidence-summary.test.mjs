import test from 'node:test';
import assert from 'node:assert/strict';
import { formatEvidenceFrequency, summarizeDailyEvidence } from '../src/core/evidence-summary.js';

test('empty and malformed evidence cannot be described as recurring', () => {
  assert.deepEqual(summarizeDailyEvidence(null), { observations: 0, observationDays: 0, latestDay: null });
  assert.deepEqual(summarizeDailyEvidence([{ day: '2026-02-30', count: 9 }, { day: 'bad', count: 2 }]),
    { observations: 0, observationDays: 0, latestDay: null });
  assert.equal(formatEvidenceFrequency(0), 'No recent evidence · review only');
});

test('many observations on one day remain single-day evidence', () => {
  const summary = summarizeDailyEvidence([
    { day: '2026-12-23', count: 5 },
    { day: '2026-12-23', count: 2 }
  ]);
  assert.deepEqual(summary, { observations: 7, observationDays: 1, latestDay: '2026-12-23' });
  assert.equal(formatEvidenceFrequency(summary.observationDays), 'Single-day evidence · review only');
});

test('two distinct days are reported as cross-day evidence, not recurrence', () => {
  const summary = summarizeDailyEvidence([
    { day: '2026-12-20', count: 1 },
    { day: '2026-12-23', count: 1 }
  ]);
  assert.equal(summary.observationDays, 2);
  assert.equal(summary.latestDay, '2026-12-23');
  assert.equal(formatEvidenceFrequency(summary.observationDays), 'Observed across 2 days · review only');
});

test('three or more distinct days are described as recurring without claiming confidence', () => {
  const summary = summarizeDailyEvidence([
    { day: '2026-12-19', count: 4 },
    { day: '2026-12-20', count: 1 },
    { day: '2026-12-23', count: 1 }
  ]);
  assert.equal(summary.observationDays, 3);
  assert.equal(formatEvidenceFrequency(summary.observationDays), 'Recurring across 3 days · review only');
});

test('frequency wording handles invalid counts safely', () => {
  assert.equal(formatEvidenceFrequency(-1), 'No recent evidence · review only');
  assert.equal(formatEvidenceFrequency(1.5), 'No recent evidence · review only');
  assert.equal(formatEvidenceFrequency(Number.MAX_SAFE_INTEGER + 1), 'No recent evidence · review only');
});
