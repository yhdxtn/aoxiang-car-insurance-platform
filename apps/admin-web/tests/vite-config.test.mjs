import test from 'node:test';
import assert from 'node:assert/strict';
import viteConfig from '../vite.config.js';

test('same-origin dev proxy removes browser Origin before forwarding to the API', () => {
  const config = viteConfig({ mode: 'development' });
  const listeners = new Map();
  config.server.proxy['/api'].configure({
    on(event, handler) {
      listeners.set(event, handler);
    },
  });

  const removed = [];
  listeners.get('proxyReq')({
    removeHeader(name) {
      removed.push(name);
    },
  });

  assert.deepEqual(removed, ['origin']);
});
