import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSiteBypassRules,
  buildScopedBuiltInRules,
  getDesiredRulesetIds,
  getProtectionEngineStatus,
  syncProtectionRules
} from '../src/protection/ruleset-manager.js';
import {
  createDefaultState,
  DYNAMIC_BUILTIN_RULE_ID_BASE,
  PROTECTION_RULESETS,
  SITE_BYPASS_RULE_ID_BASE
} from '../src/shared/constants.js';

const BUILT_IN_RULES = [
  ...Array.from({ length: PROTECTION_RULESETS.adsAndTrackers.ruleCount }, (_, index) => ({
    rulesetId: PROTECTION_RULESETS.adsAndTrackers.id,
    rule: {
      id: index + 1,
      priority: 10,
      action: { type: 'block' },
      condition: { requestDomains: [`ads-${index + 1}.example.net`], resourceTypes: ['script', 'image'] }
    }
  })),
  ...Array.from({ length: PROTECTION_RULESETS.cryptominers.ruleCount }, (_, index) => ({
    rulesetId: PROTECTION_RULESETS.cryptominers.id,
    rule: {
      id: index + 1,
      priority: 10,
      action: { type: 'block' },
      condition: { requestDomains: [`miner-${index + 1}.example.net`], resourceTypes: ['script'] }
    }
  }))
];

function makeFakeBrowser(initial = {}) {
  const state = {
    dynamicRules: structuredClone(initial.dynamicRules ?? []),
    enabledRulesets: structuredClone(initial.enabledRulesets ?? []),
    calls: []
  };
  const dnr = {
    async getDynamicRules() { return structuredClone(state.dynamicRules); },
    async updateDynamicRules({ removeRuleIds = [], addRules = [] }) {
      state.calls.push({ method: 'updateDynamicRules', removeRuleIds: [...removeRuleIds], addRules: structuredClone(addRules) });
      const remove = new Set(removeRuleIds);
      state.dynamicRules = state.dynamicRules.filter((rule) => !remove.has(rule.id));
      state.dynamicRules.push(...structuredClone(addRules));
    },
    async getEnabledRulesets() { return [...state.enabledRulesets]; },
    async updateEnabledRulesets({ enableRulesetIds = [], disableRulesetIds = [] }) {
      state.calls.push({ method: 'updateEnabledRulesets', enableRulesetIds: [...enableRulesetIds], disableRulesetIds: [...disableRulesetIds] });
      const disable = new Set(disableRulesetIds);
      state.enabledRulesets = state.enabledRulesets.filter((id) => !disable.has(id));
      for (const id of enableRulesetIds) if (!state.enabledRulesets.includes(id)) state.enabledRulesets.push(id);
    }
  };
  return { browserApi: { declarativeNetRequest: dnr }, state };
}

function configuredState({ scope = 'selected-sites', sites = [], ads = true, miners = false, globalEnabled = true } = {}) {
  const state = createDefaultState();
  state.preferences.protectionScope = scope;
  state.protectedSites = [...sites];
  state.preferences.adAndTrackerProtection = ads;
  state.preferences.cryptominerProtection = miners;
  state.globalEnabled = globalEnabled;
  return state;
}

test('packaged categories and all-sites scope are active by default', () => {
  const state = createDefaultState();
  assert.deepEqual(getDesiredRulesetIds(state), [PROTECTION_RULESETS.adsAndTrackers.id, PROTECTION_RULESETS.cryptominers.id]);
  assert.deepEqual(buildSiteBypassRules(state), []);
  assert.equal(state.preferences.protectionScope, 'all-sites');
  assert.deepEqual(state.protectedSites, []);
});

test('global master switch disables configured protection categories', () => {
  const state = configuredState({ ads: true, miners: true, globalEnabled: false });
  assert.deepEqual(getDesiredRulesetIds(state), []);
});

test('category preferences map to independent rulesets', () => {
  const state = configuredState({ scope: 'all-sites', ads: true });
  assert.deepEqual(getDesiredRulesetIds(state), [PROTECTION_RULESETS.adsAndTrackers.id]);
  state.preferences.cryptominerProtection = true;
  assert.deepEqual(getDesiredRulesetIds(state), [PROTECTION_RULESETS.adsAndTrackers.id, PROTECTION_RULESETS.cryptominers.id]);
});

test('selected-site built-in rules use topDomains without broad static rulesets', () => {
  const state = configuredState({ sites: ['example.com'], ads: true, miners: true });
  const rules = buildScopedBuiltInRules(state, BUILT_IN_RULES);
  assert.equal(rules.length, PROTECTION_RULESETS.adsAndTrackers.ruleCount + PROTECTION_RULESETS.cryptominers.ruleCount);
  assert.ok(rules.every((rule) => rule.condition.topDomains.includes('example.com')));
  assert.ok(rules.every((rule) => rule.id >= DYNAMIC_BUILTIN_RULE_ID_BASE));
  assert.deepEqual(rules.slice(0, 2).map((rule) => rule.id), [DYNAMIC_BUILTIN_RULE_ID_BASE + 1, DYNAMIC_BUILTIN_RULE_ID_BASE + 2]);
  assert.equal(rules[PROTECTION_RULESETS.adsAndTrackers.ruleCount].id, DYNAMIC_BUILTIN_RULE_ID_BASE + 1_001);
});

test('selected-site rules exclude a paused subdomain and drop a paused root site', () => {
  const state = configuredState({ sites: ['example.com'], ads: true });
  state.siteOverrides = { 'shop.example.com': false };
  const [rule] = buildScopedBuiltInRules(state, BUILT_IN_RULES);
  assert.deepEqual(rule.condition.topDomains, ['example.com']);
  assert.deepEqual(rule.condition.excludedTopDomains, ['shop.example.com']);
  state.siteOverrides = { 'example.com': false };
  assert.deepEqual(buildScopedBuiltInRules(state, BUILT_IN_RULES), []);
});

test('selected-site sync installs dynamic scoped rules and never enables static global rules', async () => {
  const { browserApi, state: fake } = makeFakeBrowser();
  const state = configuredState({ sites: ['example.com'], ads: true });
  const result = await syncProtectionRules(browserApi, state, { builtInRules: BUILT_IN_RULES });
  assert.deepEqual(fake.enabledRulesets, []);
  assert.equal(fake.dynamicRules.length, PROTECTION_RULESETS.adsAndTrackers.ruleCount);
  assert.deepEqual(fake.dynamicRules[0].condition.topDomains, ['example.com']);
  assert.equal(result.activeCategories.adsAndTrackers, true);
  assert.equal(result.protectionScope, 'selected-sites');
});

test('all-sites sync enables only configured static rulesets and clears scoped copies', async () => {
  const scoped = {
    id: DYNAMIC_BUILTIN_RULE_ID_BASE + 1,
    priority: 10,
    action: { type: 'block' },
    condition: { requestDomains: ['ads.example.net'], topDomains: ['example.com'], resourceTypes: ['script'] }
  };
  const { browserApi, state: fake } = makeFakeBrowser({ dynamicRules: [scoped] });
  const state = configuredState({ scope: 'all-sites', sites: ['example.com'], ads: true });
  await syncProtectionRules(browserApi, state, { builtInRules: BUILT_IN_RULES });
  assert.deepEqual(fake.enabledRulesets, [PROTECTION_RULESETS.adsAndTrackers.id]);
  assert.deepEqual(fake.dynamicRules, []);
});

test('selected scope with no selected sites stays inactive and requests site selection', async () => {
  const { browserApi, state: fake } = makeFakeBrowser();
  const state = configuredState({ sites: [], ads: true });
  const result = await syncProtectionRules(browserApi, state, { builtInRules: BUILT_IN_RULES });
  assert.deepEqual(fake.enabledRulesets, []);
  assert.deepEqual(fake.dynamicRules, []);
  assert.equal(result.protectedSiteCount, 0);
  const status = await getProtectionEngineStatus(browserApi, state, { builtInRules: BUILT_IN_RULES });
  assert.equal(status.needsSiteSelection, true);
  assert.equal(status.activeCategories.adsAndTrackers, false);
});

test('site pause creates a high-priority allowAllRequests rule for a selected subdomain only', () => {
  const state = configuredState({ sites: ['example.com'], ads: true });
  state.siteOverrides['shop.example.com'] = false;
  const [rule] = buildSiteBypassRules(state);
  assert.equal(rule.action.type, 'allowAllRequests');
  assert.equal(rule.priority, 1_000);
  assert.deepEqual(rule.condition, { requestDomains: ['shop.example.com'], resourceTypes: ['main_frame'] });
  assert.ok(rule.id >= SITE_BYPASS_RULE_ID_BASE);
});

test('all-sites pause supports sites that are not in a protected-site list', () => {
  const state = configuredState({ scope: 'all-sites', ads: true });
  state.siteOverrides['example.com'] = false;
  assert.equal(buildSiteBypassRules(state).length, 1);
});

test('sync preserves dynamic rules owned by other feature ID ranges', async () => {
  const unrelated = { id: 99, priority: 1, action: { type: 'block' }, condition: { urlFilter: '||example.org/', resourceTypes: ['main_frame'] } };
  const { browserApi, state: fake } = makeFakeBrowser({ dynamicRules: [unrelated] });
  const state = configuredState({ sites: ['example.com'], ads: true });
  await syncProtectionRules(browserApi, state, { builtInRules: BUILT_IN_RULES });
  assert.ok(fake.dynamicRules.some((rule) => rule.id === 99));
});

test('selected-site sync is idempotent when domains, rules and preferences do not change', async () => {
  const { browserApi, state: fake } = makeFakeBrowser();
  const state = configuredState({ sites: ['example.com'], ads: true });
  await syncProtectionRules(browserApi, state, { builtInRules: BUILT_IN_RULES });
  const count = fake.calls.length;
  await syncProtectionRules(browserApi, state, { builtInRules: BUILT_IN_RULES });
  assert.equal(fake.calls.length, count);
});

test('status detects missing selected-site rules instead of reporting synchronized', async () => {
  const { browserApi } = makeFakeBrowser();
  const state = configuredState({ sites: ['example.com'], ads: true });
  const before = await getProtectionEngineStatus(browserApi, state, { builtInRules: BUILT_IN_RULES });
  assert.equal(before.synchronized, false);
  await syncProtectionRules(browserApi, state, { builtInRules: BUILT_IN_RULES });
  const after = await getProtectionEngineStatus(browserApi, state, { builtInRules: BUILT_IN_RULES });
  assert.equal(after.synchronized, true);
  assert.equal(after.activeCategories.adsAndTrackers, true);
  assert.equal(after.activeCategories.cryptominers, false);
});

test('sync fails closed when dynamic rules cannot be installed', async () => {
  const { browserApi, state: fake } = makeFakeBrowser();
  browserApi.declarativeNetRequest.updateDynamicRules = async () => { throw new Error('dynamic rules failure'); };
  const state = configuredState({ sites: ['example.com'], ads: true });
  await assert.rejects(syncProtectionRules(browserApi, state, { builtInRules: BUILT_IN_RULES, topLevelScopeSupported: true }), /dynamic rules failure/);
  assert.deepEqual(fake.dynamicRules, []);
});


test('selected-site sync fails closed if a packaged built-in ruleset is missing or incomplete', async () => {
  const { browserApi, state: fake } = makeFakeBrowser();
  const state = configuredState({ sites: ['example.com'], ads: true });
  await assert.rejects(syncProtectionRules(browserApi, state, { builtInRules: [] }), /could not be loaded completely/);
  assert.deepEqual(fake.enabledRulesets, []);
  assert.deepEqual(fake.dynamicRules, []);
});

test('status reports an incomplete packaged rule catalog as unsynchronized', async () => {
  const { browserApi } = makeFakeBrowser();
  const state = configuredState({ sites: ['example.com'], ads: true });
  const status = await getProtectionEngineStatus(browserApi, state, { builtInRules: [BUILT_IN_RULES[0]] });
  assert.equal(status.builtInCatalogAvailable, false);
  assert.equal(status.synchronized, false);
});
