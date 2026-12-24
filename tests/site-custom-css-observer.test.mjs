import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../src/content/site-custom-css-observer.js', import.meta.url), 'utf8');

function createHarness({ globalEnabled = true, siteEnabled = true, css = 'body { color: red; }' } = {}) {
  const styles = new Map();
  const runtimeListeners = new Set();
  const storageListeners = new Set();
  const stateKey = 'localcache.next.state.v1';
  const cssKey = 'localcache.next.siteCustomCss.v1';
  const values = {
    [stateKey]: { globalEnabled, siteOverrides: siteEnabled ? {} : { 'example.com': false } },
    [cssKey]: { schemaVersion: 1, sites: [{ hostname: 'example.com', css }] }
  };
  const document = {
    getElementById(id) { return styles.get(id) ?? null; },
    createElement(tag) {
      return { tagName: tag.toUpperCase(), id: '', textContent: '', dataset: {}, remove() { styles.delete(this.id); } };
    },
    head: { append(style) { styles.set(style.id, style); } },
    documentElement: { append(style) { styles.set(style.id, style); } }
  };
  const api = {
    runtime: {
      async sendMessage() { return { ok: true }; },
      onMessage: {
        addListener(listener) { runtimeListeners.add(listener); },
        removeListener(listener) { runtimeListeners.delete(listener); }
      }
    },
    storage: {
      local: { async get(keys) { return Object.fromEntries(keys.map((key) => [key, values[key]])); } },
      onChanged: {
        addListener(listener) { storageListeners.add(listener); },
        removeListener(listener) { storageListeners.delete(listener); }
      }
    }
  };
  runInNewContext(source, {
    browser: api,
    document,
    location: { protocol: 'https:', hostname: 'example.com', pathname: '/' },
    URL,
    Set,
    Map,
    Promise,
    Array,
    Object,
    String,
    RegExp
  });
  return {
    styles,
    values,
    runtimeListeners,
    storageListeners,
    stateKey,
    cssKey,
    async settle() { await Promise.resolve(); await Promise.resolve(); },
    emitRuntime(message) { for (const listener of runtimeListeners) listener(message); },
    async emitStorage(key, newValue) {
      values[key] = newValue;
      for (const listener of storageListeners) listener({ [key]: { newValue } }, 'local');
      await this.settle();
    }
  };
}

test('custom CSS observer applies saved host CSS only while LocalCache and the site are enabled', async () => {
  const harness = createHarness();
  await harness.settle();
  assert.equal(harness.styles.get('localcache-next-site-custom-css')?.textContent, 'body { color: red; }');
  await harness.emitStorage(harness.stateKey, { globalEnabled: false, siteOverrides: {} });
  assert.equal(harness.styles.has('localcache-next-site-custom-css'), false);
  await harness.emitStorage(harness.stateKey, { globalEnabled: true, siteOverrides: { 'example.com': false } });
  assert.equal(harness.styles.has('localcache-next-site-custom-css'), false);
  await harness.emitStorage(harness.stateKey, { globalEnabled: true, siteOverrides: {} });
  assert.equal(harness.styles.get('localcache-next-site-custom-css')?.textContent, 'body { color: red; }');
});

test('custom CSS observer supports preview, undo, apply and clear messages', async () => {
  const harness = createHarness({ css: 'body { color: red; }' });
  await harness.settle();
  harness.emitRuntime({ type: 'site-css:preview', css: 'body { color: blue; }' });
  assert.equal(harness.styles.get('localcache-next-site-custom-css-preview')?.textContent, 'body { color: blue; }');
  harness.emitRuntime({ type: 'site-css:undo-preview' });
  assert.equal(harness.styles.has('localcache-next-site-custom-css-preview'), false);
  harness.emitRuntime({ type: 'site-css:apply', css: 'body { color: green; }' });
  assert.equal(harness.styles.get('localcache-next-site-custom-css')?.textContent, 'body { color: green; }');
  harness.emitRuntime({ type: 'site-css:clear', css: '' });
  assert.equal(harness.styles.has('localcache-next-site-custom-css'), false);
});

test('custom CSS observer never registers on sensitive hostnames or paths', async () => {
  const runBlocked = (hostname, pathname) => {
    const runtimeListeners = new Set();
    const storageListeners = new Set();
    const api = { runtime: { sendMessage: async () => ({ ok: true }), onMessage: { addListener: (listener) => runtimeListeners.add(listener) } }, storage: { local: { get: async () => ({}) }, onChanged: { addListener: (listener) => storageListeners.add(listener) } } };
    runInNewContext(source, { browser: api, document: { getElementById: () => null }, location: { protocol: 'https:', hostname, pathname }, URL, Set, Map, Promise, Array, Object, String, RegExp });
    return { runtimeListeners, storageListeners };
  };
  assert.equal(runBlocked('bank.example.com', '/').runtimeListeners.size, 0);
  assert.equal(runBlocked('example.com', '/checkout').runtimeListeners.size, 0);
});
