import assert from 'node:assert/strict';
import test from 'node:test';
import { signIn } from './test-session.mjs';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const core = require('./planner-core.js');
const { createApp } = require('./src/server/app.cjs');
const { createSharedPlans } = require('./src/server/shared-plans.cjs');
const { createSourceEnricher } = require('./src/server/review-sources.cjs');
const OPTIONS = { timeout: 5000 };
const SPOTS = ['上午', '下午', '晚上'].map((period, index) => ({
  day: '第1天', period, name: String(index), lat: 30, lng: 104
}));

test('paid endpoints limit calls per account and ignore forged forwarding headers', OPTIONS, async () => {
  let calls = 0;
  const app = await signIn(createApp({ config: { rateLimitMax: 1 }, provider: {
    completeJSON: async () => { calls++; return { summary: '好玩' }; }
  } }));
  const request = ip => new Request('http://local/api/spot-tips', {
    method: 'POST', headers: { 'x-forwarded-for': ip, 'content-type': 'application/json' }, body: JSON.stringify({ dest: '北京', name: `故宫${ip}` })
  });
  assert.equal((await app.fetch(request('1'), { remoteAddress: 'real' })).status, 200);
  assert.equal((await app.fetch(request('2'), { remoteAddress: 'real' })).status, 429);
  assert.equal((await app.fetch(request('3'), { remoteAddress: 'other' })).status, 429);
  assert.equal(calls, 1);
});

test('missing schedule fields and unsafe source URLs are rejected', () => {
  assert.throws(() => core.validateItinerary([{ name: 'A', period: '上午', lat: 30, lng: 104 }], 1), /日期/);
  assert.throws(() => core.normalizeItinerary([{ ...SPOTS[0], period: '' }]), /时段/);
  assert.throws(() => core.normalizeItinerary([{
    ...SPOTS[0], sources: [{ href: 'javascript:alert(1)' }]
  }]), /HTTP/);
});

test('concurrent plans share work and one cancellation preserves other subscribers', OPTIONS, async () => {
  const completion = Promise.withResolvers();
  let calls = 0;
  let workSignal;
  const run = createSharedPlans(async (input, { signal, onProgress }) => {
    calls++;
    workSignal = signal;
    onProgress({ step: 'plan' });
    return completion.promise;
  });
  const controller = new AbortController();
  const first = run({ dest: '北京' }, { signal: controller.signal });
  const progress = [];
  const second = run({ dest: '北京' }, { onProgress: event => progress.push(event) });
  const rejection = assert.rejects(first, { name: 'AbortError' });
  await Promise.resolve();
  controller.abort();
  await rejection;
  assert.equal(workSignal.aborted, false);
  completion.resolve({ spots: SPOTS });
  assert.deepEqual((await second).spots, SPOTS);
  assert.equal(calls, 1);
  assert.equal(progress.length, 1);
});

test('last subscriber cancellation aborts shared work and permits retry', OPTIONS, async () => {
  let calls = 0;
  const run = createSharedPlans(async (input, { signal }) => {
    calls++;
    if (calls > 1) return { ok: true };
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  });
  const controller = new AbortController();
  const result = run({ dest: '北京' }, { signal: controller.signal });
  const rejection = assert.rejects(result, { name: 'AbortError' });
  await Promise.resolve();
  controller.abort();
  await rejection;
  assert.deepEqual(await run({ dest: '北京' }), { ok: true });
});

test('source lookup receives cancellation rather than reporting a source error', OPTIONS, async () => {
  const started = Promise.withResolvers();
  const controller = new AbortController();
  const enricher = createSourceEnricher({}, async (url, { signal }) => {
    started.resolve(signal);
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  });
  const result = enricher.enrichTrip({ dest: '北京', spots: SPOTS }, { signal: controller.signal, amapKey: 'testamapkey' });
  const rejection = assert.rejects(result, { name: 'AbortError' });
  const upstreamSignal = await started.promise;
  controller.abort();
  await rejection;
  assert.equal(upstreamSignal.aborted, true);
});

test('ICS uses itinerary day and time, escapes text and folds UTF-8 lines', () => {
  const context = { window: {}, TextEncoder };
  vm.runInNewContext(readFileSync('public/exporters.js', 'utf8'), context);
  const exporter = context.window.TravelExport;
  const trip = { dest: '北京', spots: [{
    day: '第2天', period: '晚上', time: '20:30', name: '故宫',
    desc: '第一行\nEND:VEVENT;test,value\\end' + '长描述'.repeat(50)
  }] };
  assert.throws(() => exporter.toICS(trip), /出发日期/);
  assert.throws(() => exporter.toICS(trip, { startDate: '2026-02-30' }), /日期无效/);
  const ics = exporter.toICS(trip, { startDate: '2026-12-31' });
  const unfolded = ics.replace(/\r\n /g, '');
  assert.match(unfolded, /DTSTART:20270101T203000/);
  assert.equal(unfolded.split('\r\n').filter(line => line === 'END:VEVENT').length, 1);
  assert.ok(unfolded.includes('\\nEND:VEVENT\\;test\\,value\\\\end'));
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75);
});
