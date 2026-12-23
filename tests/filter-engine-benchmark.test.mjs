import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmark = path.join(root, 'tools/filter-benchmark/benchmark.mjs');

test('offline real-syntax benchmark self-test validates parsing and DNR compilation', () => {
  const result = spawnSync(process.execPath, [benchmark, '--self-test'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'passed');
  assert.equal(report.compiledDnrRules, 3);
  assert.equal(report.parserStats.scriptlets, 1);
  assert.equal(report.parserStats.cosmetic, 1);
});


test('root package exposes benchmark commands from the extracted source directory', () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(packageJson.scripts['benchmark:install'], 'npm --prefix tools/filter-benchmark install --no-audit --no-fund');
  assert.equal(packageJson.scripts['benchmark:self-test'], 'node tools/filter-benchmark/benchmark.mjs --self-test');
  assert.equal(packageJson.scripts.benchmark, 'npm run benchmark:install && node tools/filter-benchmark/benchmark.mjs');
});
