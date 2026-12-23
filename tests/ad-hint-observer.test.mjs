import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../src/content/click-observer.js', import.meta.url), 'utf8');

function makeElement(tagName, attrs = {}, src = '') {
  return {
    tagName: tagName.toUpperCase(),
    getAttribute(name) { return attrs[name] ?? null; },
    getBoundingClientRect() { return { width: 320, height: 250 }; },
    src
  };
}

function runObserver({ enabled, nodes = [] }) {
  const messages = [];
  let observed = false;
  const extension = {
    runtime: {
      sendMessage(message) {
        messages.push(structuredClone(message));
        if (message.type === 'learning:observer-status') return Promise.resolve({ ok: true, enabled });
        return Promise.resolve({ ok: true });
      }
    }
  };
  const document = {
    readyState: 'complete',
    documentElement: {},
    body: {},
    baseURI: 'https://example.com/',
    addEventListener() {},
    querySelectorAll() { return nodes; }
  };
  class MockMutationObserver {
    constructor(callback) { this.callback = callback; }
    observe() { observed = true; }
    disconnect() {}
  }
  const window = {};
  window.top = window;
  vm.runInNewContext(source, {
    globalThis: { browser: extension, crypto: { randomUUID: () => 'test-id' } },
    browser: extension,
    document,
    window,
    URL,
    URLSearchParams,
    MutationObserver: MockMutationObserver,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    setTimeout: () => 1,
    clearTimeout: () => {},
    console,
    Math,
    Date
  });
  return { messages, get observed() { return observed; } };
}

test('ad observer does not inspect the page when the enrolled-site check is false', async () => {
  const result = runObserver({ enabled: false, nodes: [makeElement('iframe', { id: 'advertisement-frame' })] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(result.messages, [{ type: 'learning:observer-status' }]);
  assert.equal(result.observed, false);
});

test('ad observer sends only coarse marker categories for an eligible enrolled page', async () => {
  const result = runObserver({ enabled: true, nodes: [
    makeElement('iframe', { id: 'advertisement-frame', src: 'https://ads.doubleclick.net/frame?id=private' }),
    makeElement('div', { class: 'sponsored-content ad-container' })
  ] });
  await new Promise((resolve) => setImmediate(resolve));
  const hints = result.messages.filter((message) => message.type === 'learning:record-ad-hint');
  assert.deepEqual(hints.map((message) => message.kind).sort(), [
    'ad-marked-container', 'ad-marked-frame', 'known-ad-network-frame'
  ]);
  for (const message of result.messages) {
    assert.equal('url' in message, false);
    assert.equal('hostname' in message, false);
    assert.equal('text' in message, false);
    assert.equal('class' in message, false);
    assert.equal('src' in message, false);
  }
});
