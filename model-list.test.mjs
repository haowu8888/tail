import assert from 'node:assert/strict';
import test from 'node:test';
import { signIn } from './test-session.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createApp } = require('./src/server/app.cjs');
const { modelsUrl, createModelLister } = require('./src/server/model-list.cjs');
const CONNECTION = { apiUrl: 'https://example.test/custom/v1/chat/completions?tenant=a', apiKey: 'test-key' };
const request = config => new Request('http://local/api/admin/settings/models', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(config)
});

test('model list preserves API prefix and query, authenticates without requiring model name', async () => {
  const app = await signIn(createApp({ fetchImpl: async (url, options) => {
    assert.equal(url.href, 'https://example.test/custom/v1/models?tenant=a');
    assert.equal(options.headers.authorization, 'Bearer test-key');
    return Response.json({ data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 'model-b' }] });
  } }));
  const response = await app.fetch(request(CONNECTION));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { models: ['model-a', 'model-b'] });
  assert.throws(() => modelsUrl('https://example.test/chat'), /chat\/completions/);
});

for (const [label, response, code] of [
  ['unauthorized', () => new Response('secret upstream body', { status: 401 }), 'MODEL_LIST_FAILED'],
  ['unsupported', () => new Response('', { status: 404 }), 'MODEL_LIST_FAILED'],
  ['malformed', () => Response.json({ models: ['fake'] }), 'INVALID_MODEL_LIST'],
  ['invalid id', () => Response.json({ data: [{ id: null }] }), 'INVALID_MODEL_LIST'],
  ['empty', () => Response.json({ data: [] }), 'EMPTY_MODEL_LIST']
]) {
  test(`model list reports ${label} explicitly`, async () => {
    const app = await signIn(createApp({ fetchImpl: async () => response() }));
    const result = await app.fetch(request(CONNECTION));
    assert.ok(result.status >= 400);
    const body = await result.json();
    assert.equal(body.error.code, code);
    assert.equal(JSON.stringify(body).includes('secret upstream body'), false);
  });
}

test('model list timeout covers response body and client cancellation propagates', { timeout: 5000 }, async t => {
  const lister = createModelLister({ config: { timeoutMs: 20 }, fetchImpl: async (url, { signal }) => {
    return { ok: true, json: () => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }) };
  } });
  const keepAlive = setInterval(() => {}, 100);
  t.after(() => clearInterval(keepAlive));
  await assert.rejects(lister(CONNECTION), error => error.code === 'MODEL_LIST_TIMEOUT');
  const controller = new AbortController();
  controller.abort();
  const cancelled = createModelLister({ config: {}, fetchImpl: async (url, { signal }) => {
    signal.throwIfAborted();
  } });
  await assert.rejects(cancelled(CONNECTION, controller.signal), { name: 'AbortError' });
});
