import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SiteCustomCssStore,
  SITE_CUSTOM_CSS_STORAGE_KEY,
  MAX_SITE_CUSTOM_CSS_LENGTH,
  validateSiteCustomCss
} from '../src/core/site-custom-css-store.js';

function createStorage(initial = {}) {
  const values = structuredClone(initial);
  return {
    values,
    async get(key) { return { [key]: values[key] }; },
    async set(next) { Object.assign(values, structuredClone(next)); }
  };
}

test('custom CSS accepts bounded visual rules and normalizes declarations', () => {
  const result = validateSiteCustomCss('example.com', 'article { line-height: 1.65; color: #222; }\nmain { max-width: 70rem; }');
  assert.equal(result.ok, true);
  assert.equal(result.ruleCount, 2);
  assert.match(result.css, /line-height: 1.65/);
  assert.match(result.css, /max-width: 70rem/);
});

test('custom CSS rejects remote resources, executable CSS features, at-rules and unsupported properties', () => {
  for (const css of [
    '@import url(https://example.org/a.css);',
    'body { background-image: url(https://example.org/a.png); }',
    'body { behavior: url(x); }',
    'body { position: fixed; }',
    'body { display: expression(alert(1)); }',
    'body { content: "spoof"; }',
    'body { color: red; @media screen { display: none; } }'
  ]) assert.equal(validateSiteCustomCss('example.com', css).ok, false, css);
});

test('custom CSS excludes sensitive, local and reserved website hostnames', () => {
  for (const host of ['localhost', '127.0.0.1', 'bank.example.com', 'auth.example.com', 'example.local']) {
    assert.equal(validateSiteCustomCss(host, 'body { color: red; }').ok, false, host);
  }
});

test('custom CSS enforces character and rule limits', () => {
  assert.equal(validateSiteCustomCss('example.com', `body { color: ${'x'.repeat(MAX_SITE_CUSTOM_CSS_LENGTH)}; }`).ok, false);
  const tooManyRules = Array.from({ length: 41 }, (_, index) => `.item-${index} { color: red; }`).join('\n');
  assert.equal(validateSiteCustomCss('example.com', tooManyRules).ok, false);
});

test('custom CSS store persists one exact-host entry and updates it without duplicates', async () => {
  const storage = createStorage();
  const store = new SiteCustomCssStore(storage);
  await store.set('Example.com', 'body { color: red; }');
  await store.set('example.com', 'body { color: blue; }');
  assert.equal(await store.get('example.com'), 'body { color: blue; }');
  assert.equal((await store.read()).sites.length, 1);
  assert.equal(storage.values[SITE_CUSTOM_CSS_STORAGE_KEY].sites[0].hostname, 'example.com');
});

test('blank CSS does not persist and remove clears one host only', async () => {
  const storage = createStorage();
  const store = new SiteCustomCssStore(storage);
  await store.set('one.example.com', 'body { color: red; }');
  await store.set('two.example.com', 'body { color: blue; }');
  await store.set('one.example.com', '  ');
  assert.equal(await store.get('one.example.com'), '');
  assert.equal(await store.get('two.example.com'), 'body { color: blue; }');
  await store.remove('two.example.com');
  assert.equal((await store.read()).sites.length, 0);
});

test('custom CSS store serializes concurrent updates without losing another hostname', async () => {
  const store = new SiteCustomCssStore(createStorage());
  await Promise.all([
    store.set('one.example.com', 'body { color: red; }'),
    store.set('two.example.com', 'body { color: blue; }'),
    store.set('three.example.com', 'body { color: green; }')
  ]);
  const state = await store.read();
  assert.equal(state.sites.length, 3);
  assert.equal(await store.get('two.example.com'), 'body { color: blue; }');
});
