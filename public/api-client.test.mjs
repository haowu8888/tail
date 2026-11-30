import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('./api-client.js', import.meta.url), 'utf8');
const encoder = new TextEncoder();
const TEST_TIMEOUT_MS = 5000;

function loadClient(fetch) {
  const context = { window: {}, fetch, TextDecoder };
  vm.runInNewContext(source, context);
  return context.window.ApiClient;
}

function streamedResponse(text) {
  const bytes = encoder.encode(text);
  return new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    }
  }));
}

test('client receives progress before the result is available', { timeout: TEST_TIMEOUT_MS }, async () => {
  let controller;
  let notifyProgress;
  const progress = new Promise(resolve => { notifyProgress = resolve; });
  const body = new ReadableStream({ start(value) { controller = value; } });
  const client = loadClient(async () => new Response(body));
  const results = [];
  const pending = client.streamPlan({ dest: '北京', days: 2 }, {
    progress: notifyProgress,
    result: event => results.push(event.trip)
  });
  controller.enqueue(encoder.encode('event: progress\ndata: {"step":"plan"}\n\n'));
  assert.equal((await progress).step, 'plan');
  assert.equal(results.length, 0);
  controller.enqueue(encoder.encode('event: result\ndata: {"trip":{"title":"北京亲子"}}\n\n'));
  controller.close();
  await pending;
  assert.equal(results[0].title, '北京亲子');
});

test('client parses fragmented UTF-8, CRLF, comments and multiline data', async () => {
  const text = ': heartbeat\r\n\r\nevent: result\r\ndata: {"trip":\r\ndata: {"title":"重庆夜景 🌃"}}\r\n\r\n';
  const client = loadClient(async () => streamedResponse(text));
  let trip;
  await client.streamPlan({}, { result: event => { trip = event.trip; } });
  assert.equal(trip.title, '重庆夜景 🌃');
});

test('SSE errors preserve code and details and never accept a result', async () => {
  const text = 'event: progress\ndata: {"step":"plan"}\n\nevent: error\ndata: {"error":{"code":"INCOMPLETE_PLAN","message":"仍然缺失","details":{"missingSlots":[{"day":"第1天","period":"晚上"}]}}}\n\n';
  const client = loadClient(async () => streamedResponse(text));
  let accepted = false;
  await assert.rejects(client.streamPlan({}, { result: () => { accepted = true; } }), error => {
    assert.equal(error.code, 'INCOMPLETE_PLAN');
    assert.equal(error.details.missingSlots[0].period, '晚上');
    return true;
  });
  assert.equal(accepted, false);
});

test('an empty or truncated stream fails instead of appearing successful', async () => {
  for (const text of ['', 'event: progress\ndata: {"step":"plan"}\n\n', 'event: result\ndata: {"trip":{}}']) {
    const client = loadClient(async () => streamedResponse(text));
    await assert.rejects(client.streamPlan({}), /未收到完整结果/);
  }
});

test('HTTP validation errors remain visible to the client', async () => {
  const client = loadClient(async () => Response.json({ error: { code: 'BAD_REQUEST', message: '天数无效' } }, { status: 400 }));
  await assert.rejects(client.streamPlan({}), error => error.code === 'BAD_REQUEST' && error.message === '天数无效');
});

test('malformed result events fail explicitly', async () => {
  const client = loadClient(async () => streamedResponse('event: result\ndata: {}\n\n'));
  await assert.rejects(client.streamPlan({}), /缺少 trip/);
});

test('unreachable local server reports a readable startup hint', async () => {
  const context = { window: {}, fetch: async () => { throw new TypeError('Failed to fetch'); }, TextDecoder };
  vm.runInNewContext(readFileSync(new URL('./api-client.js', import.meta.url), 'utf8'), context);
  await assert.rejects(context.window.ApiClient.models({ apiUrl: 'https://example.test/v1/chat/completions', apiKey: 'k' }), /连接不到寻境服务/);
});
