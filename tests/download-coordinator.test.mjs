import test from 'node:test';
import assert from 'node:assert/strict';
import { DownloadCoordinator, hasStorageBudget } from '../src/background/download-coordinator.js';

function fakeJobs() {
  const calls = { open: 0, recovered: 0, listInternal: 0, list: 0 };
  return {
    calls,
    async open() { calls.open += 1; },
    async markRecovered() { calls.recovered += 1; return 3; },
    async listInternal() { calls.listInternal += 1; return []; },
    async list() { calls.list += 1; return []; }
  };
}
function makeApi(contains) {
  return {
    runtime: { id: 'localcache-test', getURL: (path) => `chrome-extension://localcache-test/${path}` },
    permissions: { contains },
    storage: { local: { async get() { return {}; }, async set() {} } },
    downloads: {},
    alarms: {}
  };
}

test('permission adapter supports callback-based and Promise-based browser APIs', async () => {
  const callbackJobs = fakeJobs();
  const callbackApi = makeApi((_request, callback) => callback(true));
  const callbackCoordinator = new DownloadCoordinator({ api: callbackApi, jobStore: callbackJobs });
  assert.equal(await callbackCoordinator.hasPermission({ permissions: ['downloads'] }), true);

  const promiseJobs = fakeJobs();
  const promiseApi = makeApi(async () => true);
  const promiseCoordinator = new DownloadCoordinator({ api: promiseApi, jobStore: promiseJobs });
  assert.equal(await promiseCoordinator.hasPermission({ permissions: ['downloads'] }), true);

  const deniedJobs = fakeJobs();
  const deniedApi = makeApi(async () => false);
  const deniedCoordinator = new DownloadCoordinator({ api: deniedApi, jobStore: deniedJobs });
  assert.equal(await deniedCoordinator.hasPermission({ permissions: ['downloads'] }), false);
});

test('periodic recovery checks do not reset live jobs repeatedly during one worker lifecycle', async () => {
  const jobs = fakeJobs();
  const api = makeApi(async () => false);
  const coordinator = new DownloadCoordinator({ api, jobStore: jobs, now: () => 1_800_000_000_000 });
  await Promise.all([coordinator.recoverAndPump(), coordinator.recoverAndPump()]);
  await coordinator.recoverAndPump();
  assert.equal(jobs.calls.open, 3);
  assert.equal(jobs.calls.recovered, 1);
  assert.equal(coordinator.lastRecovery.recovered, 3);
  assert.ok(coordinator.lastRecovery.timestamp);
});

test('the complete permission and API set activates exact-click capture without a separate toggle', async () => {
  const jobs = fakeJobs();
  const api = makeApi(async () => true);
  api.downloads = { pause() {}, resume() {} };
  api.webRequest = {
    onBeforeRequest: { addListener() {}, removeListener() {} },
    onBeforeRedirect: { addListener() {}, removeListener() {} },
    onErrorOccurred: { addListener() {}, removeListener() {} }
  };
  api.alarms = { create() {}, onAlarm: { addListener() {} } };
  const coordinator = new DownloadCoordinator({ api, jobStore: jobs });
  const state = await coordinator.getSettings();
  assert.equal(state.interceptionEnabled, true);
});

test('missing any required permission or API keeps exact-click capture inactive', async () => {
  const jobs = fakeJobs();
  const api = makeApi(async (request) => !request.permissions?.includes('webRequest'));
  api.downloads = { pause() {}, resume() {} };
  api.webRequest = { onBeforeRequest: { addListener() {} }, onBeforeRedirect: { addListener() {} } };
  api.alarms = { create() {} };
  const coordinator = new DownloadCoordinator({ api, jobStore: jobs });
  assert.equal((await coordinator.getSettings()).interceptionEnabled, false);
});


test('managed transfer requires a reliable storage estimate and preserves a safety reserve', async () => {
  assert.equal(await hasStorageBudget(8 * 1024 * 1024, { estimate: async () => ({ quota: 64 * 1024 * 1024, usage: 8 * 1024 * 1024 }) }), true);
  assert.equal(await hasStorageBudget(60 * 1024 * 1024, { estimate: async () => ({ quota: 64 * 1024 * 1024, usage: 8 * 1024 * 1024 }) }), false);
  assert.equal(await hasStorageBudget(8 * 1024 * 1024, { estimate: async () => ({ quota: NaN, usage: 1 }) }), false);
  assert.equal(await hasStorageBudget(8 * 1024 * 1024, { estimate: async () => { throw new Error('unavailable'); } }), false);
  assert.equal(await hasStorageBudget(8 * 1024 * 1024, null), false);
});

function handoffJobStore({ duplicate = false } = {}) {
  const log = [];
  const records = new Map();
  return {
    log,
    records,
    async findBySource() { return null; },
    async listInternal() { return [...records.values()]; },
    async create(input) {
      log.push(['create', input.initialState, input.nativeDownloadId]);
      if (duplicate) return { duplicate: { id: 'existing-job' } };
      const job = { id: 'job-click-1', ...input, state: input.initialState ?? 'queued', filename: input.filename };
      records.set(job.id, job);
      return { job: { id: job.id } };
    },
    async get(id) { return records.get(id) ?? null; },
    async update(id, patch) {
      log.push(['update', patch.state, patch.nativeState]);
      const current = records.get(id);
      if (!current) return null;
      Object.assign(current, patch);
      return current;
    },
    async replaceUrl() { throw new Error('not used in first handoff test'); }
  };
}

function handoffApi(log, { pauseWorks = true } = {}) {
  let paused = false;
  const nativeItem = { id: 44, tabId: 8, url: 'https://cdn.example.test/file.zip', state: 'in_progress', paused: false, danger: 'safe', filename: 'file.zip' };
  return {
    runtime: { id: 'localcache-test', lastError: null },
    permissions: { async contains() { return true; } },
    storage: { local: { async get() { return {}; }, async set() {} } },
    webRequest: {
      onBeforeRequest: { addListener() {}, removeListener() {} },
      onBeforeRedirect: { addListener() {}, removeListener() {} },
      onErrorOccurred: { addListener() {}, removeListener() {} }
    },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    downloads: {
      async pause(id) { log.push(['pause', id]); if (pauseWorks) paused = true; },
      async resume(id) { log.push(['resume', id]); paused = false; },
      async search() { return [{ ...nativeItem, paused }]; }
    }
  };
}

const exactMatchedClick = {
  matchDownload() {
    return {
      sourceTabId: 8, sourceFrameId: 0, sourceElementKey: '6a112233-4455-6677-8899-aabbccddeeff',
      finalUrl: 'https://cdn.example.test/file.zip', redirectChain: ['https://cdn.example.test/file.zip']
    };
  }
};

test('click handoff is persisted as waiting-native before the browser download is paused', async () => {
  const jobs = handoffJobStore();
  const log = jobs.log;
  const api = handoffApi(log);
  const coordinator = new DownloadCoordinator({ api, jobStore: jobs, clickRegistry: exactMatchedClick });
  await coordinator.handleNativeDownloadCreated({ id: 44, tabId: 8, url: 'https://cdn.example.test/file.zip', state: 'in_progress', danger: 'safe', filename: 'file.zip' });
  assert.deepEqual(log.slice(0, 2), [['create', 'waiting-native', 44], ['pause', 44]]);
  assert.equal(jobs.records.get('job-click-1').state, 'queued');
  assert.equal(jobs.records.get('job-click-1').nativeState, 'paused');
});

test('failed native pause leaves the browser in control and marks the queue as native fallback', async () => {
  const jobs = handoffJobStore();
  const api = handoffApi(jobs.log, { pauseWorks: false });
  const coordinator = new DownloadCoordinator({ api, jobStore: jobs, clickRegistry: exactMatchedClick });
  await coordinator.handleNativeDownloadCreated({ id: 44, tabId: 8, url: 'https://cdn.example.test/file.zip', state: 'in_progress', danger: 'safe', filename: 'file.zip' });
  assert.equal(jobs.records.get('job-click-1').state, 'native-fallback');
  assert.equal(jobs.records.get('job-click-1').nativeState, 'in_progress');
});

test('an exact duplicate keeps the new native download untouched instead of pausing it', async () => {
  const jobs = handoffJobStore({ duplicate: true });
  const api = handoffApi(jobs.log);
  const coordinator = new DownloadCoordinator({ api, jobStore: jobs, clickRegistry: exactMatchedClick });
  await coordinator.handleNativeDownloadCreated({ id: 44, tabId: 8, url: 'https://cdn.example.test/file.zip', state: 'in_progress', danger: 'safe', filename: 'file.zip' });
  assert.equal(jobs.log.some(([action]) => action === 'pause'), false);
  assert.equal(jobs.log.some(([action]) => action === 'create'), true);
});

test('storage-capacity uncertainty selects native fallback, not a managed transfer', async () => {
  assert.equal(await hasStorageBudget(1024, { estimate: async () => ({ quota: 10 * 1024 * 1024, usage: 1024 * 1024 }) }), true);
  assert.equal(await hasStorageBudget(9 * 1024 * 1024, { estimate: async () => ({ quota: 10 * 1024 * 1024, usage: 1024 * 1024 }) }), false);
  assert.equal(await hasStorageBudget(1024, { estimate: async () => ({ quota: 0, usage: 0 }) }), false);
});


test('a native download event can wait briefly for its exact click message without broad URL matching', async () => {
  const jobs = handoffJobStore();
  const log = jobs.log;
  const api = handoffApi(log);
  let ready = false;
  const registry = {
    matchDownload() {
      return ready ? {
        sourceTabId: 8, sourceFrameId: 0, sourceElementKey: '6a112233-4455-6677-8899-aabbccddeeff',
        finalUrl: 'https://cdn.example.test/file.zip', redirectChain: ['https://cdn.example.test/file.zip']
      } : null;
    },
    hasPendingRequestCandidate() { return true; }
  };
  const coordinator = new DownloadCoordinator({ api, jobStore: jobs, clickRegistry: registry, now: () => 10_000 });
  const item = { id: 44, url: 'https://cdn.example.test/file.zip', startTime: new Date(10_000).toISOString(), state: 'in_progress', danger: 'safe', filename: 'file.zip' };
  await coordinator.handleNativeDownloadCreated(item);
  assert.equal(coordinator.pendingNativeDownloads.size, 1);
  assert.equal(log.some(([action]) => action === 'pause'), false);
  ready = true;
  await coordinator.retryPendingNativeDownloads();
  assert.equal(coordinator.pendingNativeDownloads.size, 0);
  assert.equal(log.some(([action]) => action === 'pause'), true);
  assert.equal(jobs.records.get('job-click-1').state, 'queued');
});

test('restart recovery keeps a still-active native handoff as the sole transfer owner', async () => {
  for (const paused of [false, true]) {
    const records = new Map([['job-1', {
      id: 'job-1', source: 'click', state: 'failed', nativeDownloadId: 44, nativeState: 'in_progress'
    }]]);
    const jobs = {
      async listInternal() { return [...records.values()]; },
      async update(id, patch) { Object.assign(records.get(id), patch); return records.get(id); }
    };
    const api = {
      runtime: { lastError: null },
      permissions: { async contains() { return true; } },
      storage: { local: { async get() { return {}; }, async set() {} } },
      downloads: { async search() { return [{ id: 44, state: 'in_progress', paused }]; } }
    };
    const coordinator = new DownloadCoordinator({ api, jobStore: jobs });
    await coordinator.recoverNativeJobs();
    assert.equal(records.get('job-1').state, 'native-fallback');
    assert.equal(records.get('job-1').nativeState, paused ? 'paused' : 'in_progress');
  }
});
