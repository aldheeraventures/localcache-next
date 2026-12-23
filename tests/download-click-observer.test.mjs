import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../src/content/download-click-observer.js', import.meta.url), 'utf8');

function makeObserver({ enabled = true } = {}) {
  const listeners = new Map();
  const messages = [];
  const statusMessages = [];
  const document = {
    baseURI: 'https://page.example/article',
    addEventListener(type, callback, capture) {
      assert.equal(capture, true);
      listeners.set(type, callback);
    }
  };
  const window = {};
  window.top = window;
  const context = {
    document, window, URL, Date, Math,
    crypto: { randomUUID: () => '6a112233-4455-6677-8899-aabbccddeeff' },
    browser: { runtime: { sendMessage(message) {
      if (message.type === 'download:observer-status') {
        statusMessages.push(message);
        return Promise.resolve({ ok: true, enabled });
      }
      messages.push(message);
      return Promise.resolve({ ok: true });
    }, onMessage: { addListener(callback) { listeners.set('runtime-message', callback); } } } }
  };
  vm.runInNewContext(source, context);
  return { listeners, messages, statusMessages };
}

async function readyObserver(options) {
  const observer = makeObserver(options);
  await Promise.resolve();
  await Promise.resolve();
  return observer;
}

function clickEvent(anchor, overrides = {}) {
  return { type: 'click', button: 0, isTrusted: true, defaultPrevented: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
    target: anchor, composedPath: () => [anchor], preventDefault() { throw new Error('observer must not cancel browser navigation'); }, ...overrides };
}

function anchor(href, { download = false, target = '' } = {}) {
  return { tagName: 'A', href, target, hasAttribute(name) { return name === 'download' && download; } };
}

test('download observer sends only the exact trusted top-frame primary click', async () => {
  const { listeners, messages, statusMessages } = await readyObserver();
  listeners.get('click')(clickEvent(anchor('https://cdn.example.test/file.zip?token=one')));
  assert.equal(statusMessages.length, 1);
  assert.equal(messages[0].type, 'download:record-click');
  assert.equal(messages[0].url, 'https://cdn.example.test/file.zip?token=one');
  assert.equal(messages[0].elementKey, '6a112233-4455-6677-8899-aabbccddeeff');
  assert.equal(Number.isSafeInteger(messages[0].timestamp), true, 'the observer preserves the exact click event time');
});

test('download attribute can opt in extensionless URLs without cancelling the click', async () => {
  const { listeners, messages } = await readyObserver();
  listeners.get('click')(clickEvent(anchor('https://cdn.example.test/export?id=4', { download: true })));
  assert.equal(messages.length, 1);
  assert.equal(messages[0].url, 'https://cdn.example.test/export?id=4');
});

test('modified, prevented, non-primary and new-tab clicks remain native', async () => {
  const { listeners, messages } = await readyObserver();
  listeners.get('click')(clickEvent(anchor('https://cdn.example.test/file.zip'), { isTrusted: false }));
  listeners.get('click')(clickEvent(anchor('https://cdn.example.test/file.zip'), { defaultPrevented: true }));
  listeners.get('click')(clickEvent(anchor('https://cdn.example.test/file.zip'), { ctrlKey: true }));
  listeners.get('click')(clickEvent(anchor('https://cdn.example.test/file.zip'), { button: 1 }));
  listeners.get('click')(clickEvent(anchor('https://cdn.example.test/file.zip', { target: '_blank' })));
  listeners.get('click')(clickEvent(anchor('https://cdn.example.test/article')));
  listeners.get('click')(clickEvent(anchor('javascript:alert(1)', { download: true })));
  assert.equal(messages.length, 0);
});


test('download observer stays inactive until the background reports interception enabled', async () => {
  const { listeners, messages, statusMessages } = await readyObserver({ enabled: false });
  listeners.get('click')(clickEvent(anchor('https://cdn.example.test/file.zip')));
  assert.equal(messages.length, 0);
  listeners.get('runtime-message')({ type: 'download:observer-state', enabled: true });
  listeners.get('click')(clickEvent(anchor('https://cdn.example.test/file.zip')));
  assert.equal(messages.length, 1);
  listeners.get('runtime-message')({ type: 'download:observer-state', enabled: false });
  listeners.get('click')(clickEvent(anchor('https://cdn.example.test/file.zip')));
  assert.equal(messages.length, 1);
  assert.equal(statusMessages.length, 1);
});
