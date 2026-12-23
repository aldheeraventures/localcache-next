import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adaptDnrRuleForTarget,
  buildSafariDomainBypassRule,
  getNetworkBackendProfile,
  hasDeclarativeNetworkBackend
} from '../src/platform/network-capabilities.js';

function fakeDnr({ stripTopDomains = false } = {}) {
  const rules = [];
  return {
    rules,
    async getEnabledRulesets() { return []; },
    async updateEnabledRulesets() {},
    async getDynamicRules() { return structuredClone(rules); },
    async updateDynamicRules({ addRules = [], removeRuleIds = [] }) {
      const remove = new Set(removeRuleIds);
      for (let index = rules.length - 1; index >= 0; index -= 1) {
        if (remove.has(rules[index].id)) rules.splice(index, 1);
      }
      for (const rule of addRules) {
        const copy = structuredClone(rule);
        if (stripTopDomains) {
          delete copy.condition.topDomains;
          delete copy.condition.excludedTopDomains;
        }
        rules.push(copy);
      }
    }
  };
}

test('DNR is treated as an optional capability and missing APIs do not prevent extension startup', async () => {
  const browserApi = { runtime: {}, declarativeNetRequest: undefined };
  assert.equal(hasDeclarativeNetworkBackend(browserApi), false);
  const profile = await getNetworkBackendProfile(browserApi);
  assert.equal(profile.supported, false);
  assert.equal(profile.scopeMode, 'none');
});

test('Chromium selected-site scope is enabled only when topDomains and excludedTopDomains survive a dynamic-rule probe', async () => {
  const dnr = fakeDnr();
  const profile = await getNetworkBackendProfile({ declarativeNetRequest: dnr }, { target: 'chromium' });
  assert.equal(profile.supported, true);
  assert.equal(profile.selectedSiteScopeSupported, true);
  assert.equal(dnr.rules.length, 0, 'temporary capability rule must always be removed');
});

test('Chromium falls back to all-sites-only when a browser silently drops topDomains conditions', async () => {
  const dnr = fakeDnr({ stripTopDomains: true });
  const profile = await getNetworkBackendProfile({ declarativeNetRequest: dnr }, { target: 'chromium' });
  assert.equal(profile.supported, true);
  assert.equal(profile.selectedSiteScopeSupported, false);
  assert.equal(profile.scopeMode, 'all-sites-only');
  assert.equal(dnr.rules.length, 0);
});

test('Firefox DNR profile does not claim Chrome top-level-domain scoping', async () => {
  const dnr = fakeDnr();
  const profile = await getNetworkBackendProfile({ declarativeNetRequest: dnr }, { target: 'firefox' });
  assert.equal(profile.supported, true);
  assert.equal(profile.selectedSiteScopeSupported, false);
  assert.match(profile.selectedSiteScopeReason, /Firefox/);
  assert.equal(dnr.rules.length, 0, 'Firefox package does not need the Chrome-specific probe');
});

test('Safari target compiles destination-domain rules to documented regexFilter conditions', () => {
  const rule = {
    id: 4,
    priority: 20,
    action: { type: 'block' },
    condition: { requestDomains: ['ads.example.com', 'tracker.example.net'], resourceTypes: ['script'] }
  };
  const compiled = adaptDnrRuleForTarget(rule, 'safari');
  assert.ok(compiled);
  assert.equal(compiled.condition.requestDomains, undefined);
  assert.match(compiled.condition.regexFilter, /ads\\\.example\\\.com/);
  assert.match(compiled.condition.regexFilter, /tracker\\\.example\\\.net/);
  assert.equal(compiled.condition.isUrlFilterCaseSensitive, false);
  assert.equal(rule.condition.requestDomains.length, 2, 'source rule must not be mutated');
});

test('Safari target drops rules that rely on undocumented initiator/top-frame condition keys', () => {
  const initiatorRule = {
    id: 5, priority: 30, action: { type: 'block' },
    condition: { initiatorDomains: ['example.com'], resourceTypes: ['script'] }
  };
  const topFrameRule = {
    id: 6, priority: 30, action: { type: 'block' },
    condition: { topDomains: ['example.com'], resourceTypes: ['script'] }
  };
  assert.equal(adaptDnrRuleForTarget(initiatorRule, 'safari'), null);
  assert.equal(adaptDnrRuleForTarget(topFrameRule, 'safari'), null);
});

test('Safari site-bypass rule uses a URL filter instead of an unlisted requestDomains condition', () => {
  const adapted = buildSafariDomainBypassRule({
    id: 7, priority: 1000, action: { type: 'allowAllRequests' },
    condition: { requestDomains: ['example.com'], resourceTypes: ['main_frame'] }
  });
  assert.equal(adapted.condition.requestDomains, undefined);
  assert.equal(adapted.condition.urlFilter, '||example.com^');
});
