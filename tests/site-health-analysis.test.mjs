import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSiteHealth } from '../src/core/site-health-analysis.js';

const healthy = {
  latest: {
    metrics: { lcpMs: 1_800, inpMs: 120, cls: 0.04 },
    counts: { failedResources: 0, scriptErrors: 0, unhandledRejections: 0, longTasks: 0, longTaskDurationMs: 0 }
  }
};

test('health analysis gives a neutral hint when no observed threshold is crossed', () => {
  const findings = analyzeSiteHealth(healthy);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].level, 'neutral');
  assert.equal(findings[0].id, 'no-prominent-signals');
});

test('health analysis reports separate performance, resource, script and long-task hints', () => {
  const findings = analyzeSiteHealth({ latest: {
    metrics: { lcpMs: 4_500, inpMs: 520, cls: 0.3 },
    counts: { failedResources: 2, scriptErrors: 1, unhandledRejections: 3, longTasks: 4, longTaskDurationMs: 700 }
  } });
  assert.deepEqual(findings.map((item) => item.id), ['lcp', 'inp', 'cls', 'resources', 'scripts', 'long-tasks']);
  assert.ok(findings.every((item) => item.title && item.evidence && item.nextStep));
  assert.equal(findings[0].level, 'attention');
  assert.equal(findings[1].level, 'attention');
  assert.equal(findings[2].level, 'attention');
  assert.equal(findings[5].level, 'attention');
});

test('health analysis avoids diagnoses when a metric sample is missing', () => {
  assert.deepEqual(analyzeSiteHealth({ latest: { metrics: {}, counts: {} } }).map((item) => item.id), ['no-prominent-signals']);
  assert.deepEqual(analyzeSiteHealth(null), []);
  assert.deepEqual(analyzeSiteHealth({}), []);
});

test('health analysis output stays bounded', () => {
  const findings = analyzeSiteHealth({ latest: {
    metrics: { lcpMs: 5_000, inpMs: 900, cls: 1 },
    counts: { failedResources: 100, scriptErrors: 100, unhandledRejections: 100, longTasks: 100, longTaskDurationMs: 10_000 }
  } });
  assert.ok(findings.length <= 8);
  assert.equal(JSON.stringify(findings).includes('stackTrace'), false);
});
