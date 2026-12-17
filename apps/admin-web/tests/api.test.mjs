import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const source = (await readFile(new URL('../src/api.js', import.meta.url), 'utf8')).replaceAll(
  'import.meta.env.VITE_API_BASE',
  '"/api/v1"',
);
const api = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
let store, calls;
function reset() {
  api.invalidateCache();
  store = new Map();
  calls = [];
  globalThis.sessionStorage = {
    getItem: (k) => store.get(k) || null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  globalThis.window = new EventTarget();
  globalThis.fetch = async (...args) => {
    calls.push(args);
    return new Response(JSON.stringify({ items: [], total: 0, page: 1, size: 20 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}
test('repeat safe GETs reuse a short-lived response without sharing mutable objects', async () => {
  reset();
  const first = await api.get('/organizations');
  first.items.push({ id: 'local-only' });
  const second = await api.get('/organizations');
  assert.equal(calls.length, 1);
  assert.deepEqual(second.items, []);
});
test('mutations invalidate cached reads before the next request', async () => {
  reset();
  await api.get('/orders?page=1');
  await api.patch('/orders/order-1/status', { status: 'PROCESSING' });
  await api.get('/orders?page=1');
  assert.equal(calls.length, 3);
});
test('cached data is cleared when the authenticated session changes', async () => {
  reset();
  api.saveSession({ token: 'first-token', user: { id: 'first-user' } });
  await api.get('/organizations');
  api.saveSession({ token: 'second-token', user: { id: 'second-user' } });
  await api.get('/organizations');
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer first-token');
  assert.equal(calls[1][1].headers.Authorization, 'Bearer second-token');
});
test('raw JSON page objects are returned without assuming a data envelope', async () => {
  reset();
  const page = await api.get('/orders?page=1&size=20');
  assert.equal(page.page, 1);
  assert.deepEqual(page.items, []);
  assert.equal(calls[0][0], '/api/v1/orders?page=1&size=20');
});

test('shared 220 reads always revalidate on the backend instead of reusing cached permission results', async () => {
  reset();
  api.saveSession({ token: 'synthetic-shared', backendMode: 'shared220' });
  await api.get('/shared220/admin/platform/orders?page=0&size=20');
  await api.get('/shared220/admin/platform/orders?page=0&size=20');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([url, options]) => url.startsWith('/api/v1/shared220/') && options.method === 'GET'));
});

test('backend discovery and login never forward a token saved for the previous backend', async () => {
  reset();
  api.saveSession({ token: 'synthetic-old-local' });
  await api.get('/public/config', { cacheTtl: 0 });
  await api.post('/auth/login', { username: 'synthetic', password: 'synthetic' });
  assert.ok(calls.every(([, options]) => !('Authorization' in options.headers)));
});
test('Bearer authentication is sent only from the locally verified session', async () => {
  reset();
  api.saveSession({ token: 'test-token', user: { id: 'u' } });
  await api.get('/auth/me');
  assert.equal(calls[0][1].headers.Authorization, 'Bearer test-token');
  assert.equal(calls[0][1].cache, 'no-store');
});
test('401 clears local login and notifies the application', async () => {
  reset();
  api.saveSession({ token: 'expired' });
  let expired = false;
  window.addEventListener('tk:unauthorized', () => (expired = true));
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ code: 'UNAUTHORIZED', message: '登录已过期' }), { status: 401 });
  await assert.rejects(api.get('/auth/me'), (e) => e.status === 401 && e.message === '登录已过期');
  assert.equal(api.session(), null);
  assert.ok(expired);
});
test('multipart uploads let the browser supply the boundary', async () => {
  reset();
  const body = new FormData();
  body.append('source', 'WEB');
  await api.post('/sessions/s/files', body);
  assert.equal(calls[0][1].body, body);
  assert.equal(calls[0][1].headers['Content-Type'], undefined);
});
test('a timed-out mutation is not automatically retried', async () => {
  reset();
  globalThis.fetch = async (_url, options) => {
    calls.push(options);
    return new Promise((resolve, reject) =>
      options.signal.addEventListener(
        'abort',
        () => reject(new DOMException('Aborted', 'AbortError')),
        { once: true },
      ),
    );
  };
  await assert.rejects(
    api.post('/sessions/s/quotes', { idempotencyKey: 'fixed-request' }, { timeout: 2 }),
    (e) => e.code === 'TIMEOUT',
  );
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].body).idempotencyKey, 'fixed-request');
});
test('authorization failures preserve the server business error without pretending success', async () => {
  reset();
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ code: 'FORBIDDEN', message: '无权查看此组织' }), { status: 403 });
  await assert.rejects(api.get('/orders/o'), (e) => e.status === 403 && e.code === 'FORBIDDEN');
});
test('query parameters are encoded rather than concatenated from search text', () => {
  assert.equal(
    api.query({ search: '云A&status=CANCELLED', page: 1, status: '' }),
    'search=%E4%BA%91A%26status%3DCANCELLED&page=1',
  );
});

test('late private reads and old 401 responses cannot cross a login change', async () => {
  for (const status of [200,401]) {
    reset();
    api.saveSession({token:'synthetic-old'});
    let release;
    globalThis.fetch = () => new Promise(resolve => { release = resolve; });
    const oldRequest = api.get('/sessions/private-session');
    api.saveSession({token:'synthetic-new'});
    release(new Response(JSON.stringify({items:['old account only']}), {status}));
    await assert.rejects(oldRequest, err => err.code === 'AUTH_CHANGED');
    assert.equal(api.session().token, 'synthetic-new');
  }
});
