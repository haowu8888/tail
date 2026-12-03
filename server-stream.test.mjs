import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';
import { signIn, MODEL } from './test-session.mjs';

const require = createRequire(import.meta.url);
const { createApp } = require('./src/server/app.cjs');
const TEST_TIMEOUT_MS = 5_000;
const TEST_OPTIONS = { timeout: TEST_TIMEOUT_MS };
const PLAN_INPUT = Object.freeze({ dest: '重庆', days: 1 });
const SPOTS = Object.freeze([
    { day: '第1天', period: '上午', name: '解放碑', lat: 29.563, lng: 106.577 },
    { day: '第1天', period: '下午', name: '磁器口', lat: 29.581, lng: 106.45 },
    { day: '第1天', period: '晚上', name: '洪崖洞', lat: 29.562, lng: 106.585 }
]);

// 测试按顺序执行，当前用例的会话 Cookie 放在这里给 requestOptions 用
let cookie = '';

async function startApp(t, provider) {
    const app = createApp({ config: { cacheTtlMs: 0 }, provider, providerFactory: () => provider });
    ({ cookie } = await signIn(app));
    const server = app.listen(0);
    await once(server, 'listening');
    t.after(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });
    return `http://127.0.0.1:${server.address().port}`;
}

function requestOptions(signal) {
    return {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(PLAN_INPUT),
        signal
    };
}

async function readRemaining(reader) {
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return text + decoder.decode();
        text += decoder.decode(value, { stream: true });
    }
}

test('HTTP SSE sends progress before provider completes, then result', TEST_OPTIONS, async t => {
    const completion = Promise.withResolvers();
    const controller = new AbortController();
    const baseUrl = await startApp(t, { completeJSON: () => completion.promise });
    t.after(() => { controller.abort(); completion.resolve(SPOTS); });
    const response = await fetch(`${baseUrl}/api/plan/stream`, requestOptions(controller.signal));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const reader = response.body.getReader();
    const firstChunk = new TextDecoder().decode((await reader.read()).value);
    assert.match(firstChunk, /event: progress/);
    assert.doesNotMatch(firstChunk, /event: result/);
    completion.resolve(SPOTS);
    const remaining = await readRemaining(reader);
    assert.match(remaining, /event: result/);
    const resultData = remaining.match(/event: result\ndata: (.+)\n\n/)[1];
    const { trip } = JSON.parse(resultData);
    assert.equal(trip.days, PLAN_INPUT.days);
    assert.equal(trip.budget, '费用待核实');
});

test('HTTP SSE sends an explicit error event when generation fails', TEST_OPTIONS, async t => {
    const error = Object.assign(new Error('上游连接失败'), {
        code: 'UPSTREAM_FAILED', status: 502, details: { upstreamStatus: 503 }
    });
    const baseUrl = await startApp(t, { completeJSON: async () => { throw error; } });
    const response = await fetch(`${baseUrl}/api/plan/stream`, requestOptions());
    const body = await response.text();
    assert.match(body, /event: progress/);
    assert.doesNotMatch(body, /event: result/);
    const errorData = body.match(/event: error\ndata: (.+)\n\n/)[1];
    assert.deepEqual(JSON.parse(errorData), {
        error: { code: 'UPSTREAM_FAILED', message: '上游连接失败', details: { upstreamStatus: 503 } }
    });
});

test('HTTP SSE cancellation aborts provider work and leaves server usable', TEST_OPTIONS, async t => {
    const cancelled = Promise.withResolvers();
    const provider = {
        completeJSON(prompt, temperature, { signal }) {
            return new Promise((resolve, reject) => {
                signal.addEventListener('abort', () => {
                    cancelled.resolve(signal.reason);
                    reject(signal.reason);
                }, { once: true });
            });
        }
    };
    const baseUrl = await startApp(t, provider);
    const controller = new AbortController();
    t.after(() => controller.abort());
    const response = await fetch(`${baseUrl}/api/plan/stream`, requestOptions(controller.signal));
    const reader = response.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /event: progress/);
    await reader.cancel();
    assert.equal((await cancelled.promise).name, 'AbortError');
    const health = await fetch(`${baseUrl}/health`);
    assert.deepEqual(await health.json(), { ok: true });
});

test('invalid JSON receives HTTP 400 before opening an SSE stream', TEST_OPTIONS, async t => {
    const baseUrl = await startApp(t, { completeJSON: async () => SPOTS });
    const response = await fetch(`${baseUrl}/api/plan/stream`, {
        ...requestOptions(), body: '{invalid'
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'BAD_REQUEST');
});

test('connection test failures return structured HTTP errors', TEST_OPTIONS, async t => {
    const provider = { completeJSON: async () => { throw new Error('连接失败'); } };
    const baseUrl = await startApp(t, provider);
    const response = await fetch(`${baseUrl}/api/admin/settings/test`, { ...requestOptions(), body: JSON.stringify(MODEL) });
    assert.equal(response.status, 500);
    assert.equal((await response.json()).error.message, '连接失败');
});

test('static boundary rejects a sibling directory with the public prefix', TEST_OPTIONS, async t => {
    const baseUrl = await startApp(t, { completeJSON: async () => SPOTS });
    const response = await fetch(`${baseUrl}/%2e%2e%2fpublic-sibling/private.json`);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'FORBIDDEN');
});

const [MORNING_SPOT, AFTERNOON_SPOT, EVENING_SPOT] = SPOTS;
const REPAIR_RESULTS = [
    { shape: 'single spot object', value: EVENING_SPOT },
    { shape: 'spot array', value: [EVENING_SPOT] },
    { shape: 'spots envelope', value: { spots: [EVENING_SPOT] } }
];

for (const { shape, value } of REPAIR_RESULTS) {
    test(`HTTP plan accepts a repair result as ${shape}`, TEST_OPTIONS, async t => {
        let calls = 0;
        const provider = {
            completeJSON: async prompt => {
                if (String(prompt).includes('人均花费')) return { spots: [] };
                calls += 1;
                return calls === 1 ? [MORNING_SPOT, AFTERNOON_SPOT] : value;
            }
        };
        const baseUrl = await startApp(t, provider);
        const response = await fetch(`${baseUrl}/api/plan`, requestOptions());
        const body = await response.json();
        assert.equal(response.status, 200);
        assert.equal(calls, 2);
        assert.deepEqual(body.trip.spots.map(spot => spot.name), SPOTS.map(spot => spot.name));
    });
}
