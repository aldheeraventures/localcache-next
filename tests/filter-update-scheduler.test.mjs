import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateFailureRetryAt,
  calculateNextUpdateAt,
  getNextFilterUpdateTime,
  getScheduledDueSources,
  isEligibleForAutomaticUpdate,
  normalizeUpdateIntervalDays
} from '../src/protection/filter-update-scheduler.js';

const base = {
  id: 'a', enabled: true, autoUpdate: true,
  reviewStatus: 'reviewed-by-user', updateIntervalDays: 7,
  nextUpdateAt: '2026-12-22T00:00:00.000Z'
};

test('automatic updates require enabled and user-reviewed sources', () => {
  assert.equal(isEligibleForAutomaticUpdate(base), true);
  assert.equal(isEligibleForAutomaticUpdate({ ...base, enabled: false }), false);
  assert.equal(isEligibleForAutomaticUpdate({ ...base, reviewStatus: 'unreviewed' }), false);
  assert.equal(isEligibleForAutomaticUpdate({ ...base, autoUpdate: false }), false);
  assert.equal(isEligibleForAutomaticUpdate({ ...base, nextUpdateAt: 'invalid' }), false);
});

test('update intervals are limited to the supported fixed choices', () => {
  for (const value of [1, 3, 7, 14, 30]) assert.equal(normalizeUpdateIntervalDays(value), value);
  assert.equal(normalizeUpdateIntervalDays(2), 7);
  assert.equal(normalizeUpdateIntervalDays('7'), 7);
});

test('next update calculation uses the selected day interval', () => {
  const now = Date.parse('2026-12-22T00:00:00.000Z');
  assert.equal(calculateNextUpdateAt(3, now), '2026-12-25T00:00:00.000Z');
});

test('failure retry uses capped exponential backoff within the selected interval', () => {
  const now = Date.parse('2026-12-22T00:00:00.000Z');
  assert.equal(calculateFailureRetryAt({ ...base, updateFailureCount: 1 }, now), '2026-12-23T00:00:00.000Z');
  assert.equal(calculateFailureRetryAt({ ...base, updateFailureCount: 2 }, now), '2026-12-24T00:00:00.000Z');
  assert.equal(calculateFailureRetryAt({ ...base, updateFailureCount: 8 }, now), '2026-12-29T00:00:00.000Z');
  assert.equal(calculateFailureRetryAt({ ...base, updateIntervalDays: 3, updateFailureCount: 8 }, now), '2026-12-25T00:00:00.000Z');
});

test('scheduler chooses the earliest eligible one-shot time', () => {
  const now = Date.parse('2026-12-22T00:00:00.000Z');
  const sources = [
    { ...base, id: 'later', nextUpdateAt: '2026-12-25T00:00:00.000Z' },
    { ...base, id: 'earlier', nextUpdateAt: '2026-12-23T00:00:00.000Z' },
    { ...base, id: 'disabled', enabled: false, nextUpdateAt: '2026-12-22T00:00:00.000Z' }
  ];
  assert.equal(getNextFilterUpdateTime(sources, now), Date.parse('2026-12-23T00:00:00.000Z'));
});

test('due source list is ordered and excludes future or ineligible sources', () => {
  const now = Date.parse('2026-12-22T12:00:00.000Z');
  const sources = [
    { ...base, id: 'b', nextUpdateAt: '2026-12-22T10:00:00.000Z' },
    { ...base, id: 'a', nextUpdateAt: '2026-12-22T10:00:00.000Z' },
    { ...base, id: 'future', nextUpdateAt: '2026-12-23T10:00:00.000Z' },
    { ...base, id: 'unreviewed', reviewStatus: 'unreviewed' }
  ];
  assert.deepEqual(getScheduledDueSources(sources, now).map((source) => source.id), ['a', 'b']);
});

test('no eligible sources yields no scheduled alarm', () => {
  assert.equal(getNextFilterUpdateTime([{ ...base, autoUpdate: false }]), null);
});
