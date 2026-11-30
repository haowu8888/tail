import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

function worker(fetchImpl, initial = new Map()) {
  const handlers = {};
  const removed = [];
  const cache = {
    addAll: async assets => assets.forEach(asset => initial.set(asset, new Response(asset))),
    put: async (key, value) => initial.set(typeof key === 'string' ? key : key.url, value),
    match: async key => initial.get(typeof key === 'string' ? key : key.url)
  };
  const context = {
    URL, fetch: fetchImpl,
    caches: { open: async () => cache, keys: async () => ['xunjing-v2', 'other-app'],
      delete: async key => removed.push(key) },
    self: { location: { origin: 'http://local' }, addEventListener: (type, callback) => { handlers[type] = callback; } }
  };
  vm.runInNewContext(readFileSync(new URL('./sw.js', import.meta.url), 'utf8'), context);
  return { handlers, initial, removed };
}

async function dispatch(handlers, request) {
  let result;
  handlers.fetch({ request, respondWith: promise => { result = promise; } });
  return result;
}

test('worker refreshes assets from network and caches the new response', async () => {
  const { handlers, initial } = worker(async () => new Response('new'));
  const request = new Request('http://local/app.js');
  initial.set(request.url, new Response('old'));
  assert.equal(await (await dispatch(handlers, request)).text(), 'new');
  assert.equal(await initial.get(request.url).text(), 'new');
});

test('offline navigation with shared query uses app shell and uncached failures remain errors', async () => {
  const failure = new Error('offline');
  const { handlers } = worker(async () => { throw failure; }, new Map([['/', new Response('shell')]]));
  const request = { url: 'http://local/?trip=abc', method: 'GET', mode: 'navigate' };
  assert.equal(await (await dispatch(handlers, request)).text(), 'shell');
  await assert.rejects(dispatch(handlers, new Request('http://local/missing.js')), /offline/);
});

test('worker activation preserves unrelated application caches', async () => {
  const { handlers, removed } = worker(async () => new Response('ok'));
  let result;
  handlers.activate({ waitUntil: promise => { result = promise; } });
  await result;
  assert.deepEqual(removed, ['xunjing-v2']);
});
