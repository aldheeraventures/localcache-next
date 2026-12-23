import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../src/content/click-observer.js', import.meta.url), 'utf8');

function createObserver() {
  const listeners = new Map();
  const messages = [];
  const document = {
    baseURI: 'https://page.example/watch',
    addEventListener(type, callback, capture) {
      assert.equal(capture, true, 'observer should run during capture phase');
      listeners.set(type, callback);
    }
  };
  const context = {
    document,
    URL,
    Date,
    Math,
    crypto: { randomUUID: () => 'test-intent-id' },
    browser: {
      runtime: {
        sendMessage(message) {
          messages.push(message);
          return Promise.resolve({ ok: true });
        }
      }
    }
  };
  vm.runInNewContext(source, context);
  return { listeners, messages };
}

function clickEvent({ href, type = 'click', button = 0, isTrusted = true, defaultPrevented = false, altKey = false }) {
  const anchor = { tagName: 'A', href };
  return {
    type, button, isTrusted, defaultPrevented, altKey,
    target: anchor,
    composedPath: () => [anchor]
  };
}

test('trusted primary click sends the exact destination including query token', () => {
  const { listeners, messages } = createObserver();
  listeners.get('click')(clickEvent({ href: 'https://files.example/get?id=7&token=selected' }));
  assert.equal(messages.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(messages[0])), {
    type: 'protection:record-click-intent',
    intent: { id: 'test-intent-id', destination: 'https://files.example/get?id=7&token=selected' }
  });
});

test('untrusted synthetic clicks are ignored', () => {
  const { listeners, messages } = createObserver();
  listeners.get('click')(clickEvent({ href: 'https://files.example/get', isTrusted: false }));
  assert.equal(messages.length, 0);
});

test('middle-click is observed through auxclick', () => {
  const { listeners, messages } = createObserver();
  listeners.get('auxclick')(clickEvent({ href: 'https://files.example/get?m=1', type: 'auxclick', button: 1 }));
  assert.equal(messages.length, 1);
  assert.equal(messages[0].intent.destination, 'https://files.example/get?m=1');
});

test('unexpected buttons, alt-clicks and prevented events are ignored', () => {
  const { listeners, messages } = createObserver();
  listeners.get('click')(clickEvent({ href: 'https://files.example/a', button: 2 }));
  listeners.get('click')(clickEvent({ href: 'https://files.example/b', altKey: true }));
  listeners.get('click')(clickEvent({ href: 'https://files.example/c', defaultPrevented: true }));
  assert.equal(messages.length, 0);
});

test('non-web and overlong URLs are ignored', () => {
  const { listeners, messages } = createObserver();
  listeners.get('click')(clickEvent({ href: 'javascript:alert(1)' }));
  listeners.get('click')(clickEvent({ href: `https://files.example/${'x'.repeat(8200)}` }));
  assert.equal(messages.length, 0);
});
