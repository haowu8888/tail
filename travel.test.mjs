import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { signIn } from './test-session.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createApp } = require('./src/server/app.cjs');

const MODEL = { apiUrl: 'https://example.test/v1/chat/completions', model: 'm', apiKey: 'test-only-key' };
const SOURCE = { amapKey: 'webservicekey01' };
const TODAY = new Date().toISOString().slice(0, 10);
const TOMORROW = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const SPOTS = [
  { day: '第1天', period: '上午', name: '断桥', lat: 30.26, lng: 120.15 },
  { day: '第1天', period: '下午', name: '孤山', lat: 30.256, lng: 120.144 },
  { day: '第1天', period: '晚上', name: '河坊街', lat: 30.244, lng: 120.17 },
  { day: '第2天', period: '上午', name: '灵隐寺', lat: 30.24, lng: 120.1 },
  { day: '第2天', period: '下午', name: '龙井村', lat: 30.23, lng: 120.12 },
  { day: '第2天', period: '晚上', name: '湖滨', lat: 30.258, lng: 120.163 }
];

function post(url, body) {
  return new Request(`http://local${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

// 假高德：地理编码、天气、景点（坐标比 AI 的偏一点）、步行/公交/驾车路线
function fakeAmap(calls = []) {
  return async url => {
    const { pathname, searchParams } = new URL(url);
    calls.push(pathname);
    const reply = data => new Response(JSON.stringify({ status: '1', ...data }));
    if (pathname === '/v3/geocode/geo') return reply({ geocodes: [{ adcode: '330100' }] });
    if (pathname === '/v3/weather/weatherInfo') {
      return reply({ forecasts: [{ city: '杭州市', casts: [
        { date: TODAY, dayweather: '小雨', nightweather: '小雨', daytemp: '14', nighttemp: '8' },
        { date: TOMORROW, dayweather: '晴', nightweather: '多云', daytemp: '16', nighttemp: '7' }
      ] }] });
    }
    if (pathname === '/v3/place/text') {
      const spot = SPOTS.find(item => item.name === searchParams.get('keywords'));
      return reply({ pois: spot ? [{ name: spot.name, location: `${(spot.lng + 0.001).toFixed(6)},${(spot.lat + 0.001).toFixed(6)}` }] : [] });
    }
    if (pathname === '/v3/direction/walking') return reply({ route: { paths: [{ distance: '900', duration: '720', steps: [{ polyline: '120.15,30.26;120.146,30.258' }] }] } });
    if (pathname === '/v3/direction/transit/integrated') {
      return reply({ route: { transits: [{ cost: '4.0', duration: searchParams.get('origin').startsWith('120.121') && searchParams.get('destination').startsWith('120.164') ? '3600' : '1920', distance: '5300', segments: [
        { walking: { steps: [{ polyline: '120.1,30.24;120.11,30.24' }] }, bus: { buslines: [{ name: '地铁1号线(湘湖--临平)', polyline: '120.11,30.24;120.16,30.25' }] } }
      ] }] } });
    }
    if (pathname === '/v3/direction/driving') assert.equal(searchParams.get('extensions'), 'all');
    if (pathname === '/v3/direction/driving') return reply({ route: { taxi_cost: '23', paths: [{ distance: '6100', duration: '960', steps: [{ polyline: '120.1,30.24;120.12,30.23' }] }] } });
    return new Response(JSON.stringify({ status: '0', info: 'UNKNOWN', infocode: '20000' }));
  };
}

function fakeProvider(prompts) {
  return {
    completeJSON: async prompt => {
      prompts.push(prompt);
      if (prompt.includes('住宿区域')) return { stays: [{ day: '第1天', area: '湖滨商圈', reason: '离第二天首站近', price: 260 }, { day: '第2天', area: '多余的一晚' }] };
      if (prompt.includes('人均花费')) return { spots: [], daily: { hotel: 200, food: 100, transport: 30 } };
      return SPOTS;
    }
  };
}

test('plan streams a draft first, then fills weather-aware prompt, real legs, stays and amap coordinates', async () => {
  const prompts = [];
  const amapCalls = [];
  const app = (await signIn(createApp({ config: { amapIntervalMs: 0 }, providerFactory: () => fakeProvider(prompts), fetchImpl: fakeAmap(amapCalls) }), { model: MODEL, amapKey: SOURCE.amapKey }));
  const response = await app.fetch(post('/api/plan/stream', {
    dest: '杭州', days: 2, startDate: TODAY,
    preferences: { transport: '公共交通优先' }
  }));
  const events = (await response.text()).split('\n\n').filter(Boolean).map(chunk => ({
    type: chunk.match(/^event: (.+)$/m)[1],
    data: JSON.parse(chunk.match(/^data: (.+)$/m)[1])
  }));
  const draftAt = events.findIndex(event => event.data.step === 'draft');
  const resultAt = events.findIndex(event => event.type === 'result');
  assert.ok(draftAt > -1 && draftAt < resultAt, '初稿要在完整结果之前');
  assert.equal(events[draftAt].data.trip.spots.length, 6);
  assert.equal(events[draftAt].data.trip.legs, undefined);

  assert.match(prompts[0], new RegExp(`出发日期：${TODAY}`));
  assert.match(prompts[0], /天气预报：第1天 小雨 8~14℃；第2天 晴转多云 7~16℃/);

  const { trip } = events[resultAt].data;
  assert.equal(trip.startDate, TODAY);
  assert.equal(trip.adcode, '330100');
  // 坐标换成高德的
  assert.equal(trip.spots.find(spot => spot.name === '断桥').lng, 120.151);
  // 断桥→孤山 不到 1.5km 走路；孤山→河坊街 坐地铁；第一天最后一站和第二天第一站之间不算
  assert.deepEqual(Object.keys(trip.legs).sort(), ['孤山→河坊街', '灵隐寺→龙井村', '龙井村→湖滨', '断桥→孤山'].sort());
  assert.equal(trip.legs['断桥→孤山'].mode, 'walk');
  assert.equal(trip.legs['断桥→孤山'].minutes, 12);
  assert.deepEqual(trip.legs['断桥→孤山'].path, [[30.26, 120.15], [30.258, 120.146]]);
  assert.equal(trip.legs['孤山→河坊街'].mode, 'transit');
  assert.equal(trip.legs['孤山→河坊街'].summary, '地铁1号线');
  assert.equal(trip.legs['孤山→河坊街'].minutes, 32);
  assert.equal(trip.legs['孤山→河坊街'].cost, 4);
  assert.equal(trip.legs['孤山→河坊街'].taxi, undefined);
  // 公交要 60 分钟时附上打车对比
  assert.equal(trip.legs['龙井村→湖滨'].minutes, 60);
  assert.deepEqual(trip.legs['龙井村→湖滨'].taxi, { minutes: 16, cost: 23 });
  // 只有 1 晚：多余的第 2 晚被丢掉；住宿按建议价 260 算
  assert.deepEqual(trip.stays, [{ day: '第1天', area: '湖滨商圈', reason: '离第二天首站近', price: 260 }]);
  assert.equal(trip.budget, `人均约 ¥${260 + 200 + 60}`);
});

test('taxi preference plans driving legs with taxi fares; no amap key means no legs', async () => {
  const app = (await signIn(createApp({ config: { amapIntervalMs: 0 }, providerFactory: () => fakeProvider([]), fetchImpl: fakeAmap() }), { amapKey: SOURCE.amapKey }));
  const legsResponse = await app.fetch(post('/api/legs', {
    transport: '打车优先', city: '杭州',
    pairs: [{ from: SPOTS[3], to: SPOTS[4] }, { from: { name: '坏', lat: 'x', lng: 1 }, to: SPOTS[4] }]
  }));
  const { legs } = await legsResponse.json();
  assert.deepEqual(Object.keys(legs), ['灵隐寺→龙井村']);
  assert.equal(legs['灵隐寺→龙井村'].mode, 'taxi');
  assert.equal(legs['灵隐寺→龙井村'].cost, 23);
  assert.equal(legs['灵隐寺→龙井村'].km, 6.1);

  const missingKey = await (await signIn(createApp({}))).fetch(post('/api/legs', { pairs: [] }));
  assert.equal(missingKey.status, 400);
  assert.match((await missingKey.json()).error.message, /高德 Key/);
});

test('weather endpoint geocodes the destination once and returns the forecast', async () => {
  const calls = [];
  const app = (await signIn(createApp({ config: { amapIntervalMs: 0 }, fetchImpl: fakeAmap(calls) }), { amapKey: SOURCE.amapKey }));
  const first = await (await app.fetch(post('/api/weather', { dest: '杭州' }))).json();
  assert.equal(first.adcode, '330100');
  assert.equal(first.casts[0].day, '小雨');
  await app.fetch(post('/api/weather', { dest: '杭州' }));
  assert.deepEqual(calls, ['/v3/geocode/geo', '/v3/weather/weatherInfo']);
});

test('single spot lookup makes one model call and prefers the amap location near the replaced stop', async () => {
  const prompts = [];
  const app = (await signIn(createApp({
    config: { amapIntervalMs: 0 },
    providerFactory: () => ({ completeJSON: async prompt => {
      prompts.push(prompt);
      return { name: '别的名字', lat: 31, lng: 121, tag: '寺庙', desc: '古刹', cost: '75元', costNote: '门票', tips: { summary: '值得早去' } };
    } }),
    fetchImpl: fakeAmap()
  }), { model: MODEL, amapKey: SOURCE.amapKey }));
  const response = await app.fetch(post('/api/spot', { dest: '杭州', name: '灵隐寺', near: { lat: 30.25, lng: 120.12 } }));
  const { spot } = await response.json();
  assert.equal(response.status, 200);
  assert.equal(prompts.length, 1);
  assert.equal(spot.name, '灵隐寺');
  assert.equal(spot.lat, 30.241);
  assert.equal(spot.lng, 120.101);
  assert.equal(spot.cost, 75);
  assert.equal(spot.tips.summary, '值得早去');
  assert.equal(spot.sources.find(source => source.id === 'amap').status, 'ok');
});

test('share links store trips server-side under a stable short id', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xunjing-share-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = (await signIn(createApp({ config: { dataDir: dir } })));
  const trip = { id: '1', dest: '杭州', title: '杭州 2日', spots: [{ name: '断桥' }] };
  const { id } = await (await app.fetch(post('/api/share', { trip }))).json();
  assert.match(id, /^[A-Za-z0-9_-]{10}$/);
  assert.equal((await (await app.fetch(post('/api/share', { trip }))).json()).id, id);
  const loaded = await (await app.fetch(new Request(`http://local/api/share/${id}`))).json();
  assert.deepEqual(loaded.trip, trip);
  assert.equal((await app.fetch(new Request('http://local/api/share/..%2F..%2Fx'))).status, 404);
  assert.equal((await app.fetch(post('/api/share', { trip: { title: 'x' } }))).status, 400);
});
