import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { createRequire } from 'node:module';
import { signIn } from './test-session.mjs';

const require = createRequire(import.meta.url);
const Core = require('./planner-core.js');
const { createApp } = require('./src/server/app.cjs');
const { wgs84ToGcj02 } = require('./src/server/geocode.cjs');

const MODEL = { apiUrl: 'https://example.test/v1/chat/completions', model: 'm', apiKey: 'test-only-key' };
const AMAP_KEY = 'webservicekey01';
const TODAY = new Date().toISOString().slice(0, 10);

const NEARBY_SPOTS = [
  { day: '第1天', period: '上午', time: '09:00', name: '断桥残雪', lat: 30.26, lng: 120.15, desc: '西湖起点' },
  { day: '第1天', period: '下午', time: '14:00', name: '孤山公园', lat: 30.256, lng: 120.144, desc: '湖心赏景' },
  { day: '第1天', period: '晚上', time: '19:00', name: '湖滨银泰', lat: 30.258, lng: 120.163, desc: '夜景美食' }
];

function post(url, body) {
  return new Request(`http://local${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
}

function fakeAmap(calls = []) {
  return async url => {
    const { pathname, searchParams } = new URL(url);
    calls.push({ pathname, query: Object.fromEntries(searchParams.entries()) });
    const reply = data => new Response(JSON.stringify({ status: '1', ...data }));
    if (pathname === '/v3/geocode/regeo') {
      const location = searchParams.get('location') || '';
      if (location.startsWith('116.')) {
        return reply({
          regeocode: {
            formatted_address: '北京市朝阳区三里屯街道工体北路',
            addressComponent: { province: '北京市', city: [], district: '朝阳区', township: '三里屯街道', adcode: '110105', streetNumber: { street: '工体北路' } }
          }
        });
      }
      return reply({
        regeocode: {
          formatted_address: '浙江省杭州市西湖区西溪街道文三路100号',
          addressComponent: { province: '浙江省', city: '杭州市', district: '西湖区', township: '西溪街道', adcode: '330106', streetNumber: { street: '文三路' } }
        }
      });
    }
    if (pathname === '/v3/geocode/geo') {
      const address = searchParams.get('address') || '';
      if (address.includes('文三路')) {
        return reply({ geocodes: [{ province: '浙江省', city: '杭州市', district: '西湖区', adcode: '330106', formatted_address: '浙江省杭州市西湖区文三路', location: '120.142000,30.275000' }] });
      }
      return reply({ geocodes: [] });
    }
    if (pathname === '/v3/place/text') {
      const kw = searchParams.get('keywords') || '';
      if (kw === '西溪湿地') {
        return reply({ pois: [{ name: '西溪湿地', pname: '浙江省', cityname: '杭州市', adname: '西湖区', adcode: '330106', address: '天目山路518号', location: '120.064000,30.268000' }] });
      }
      const spot = NEARBY_SPOTS.find(item => item.name === kw);
      return reply({ pois: spot ? [{ name: spot.name, location: `${spot.lng.toFixed(6)},${spot.lat.toFixed(6)}` }] : [] });
    }
    if (pathname === '/v3/weather/weatherInfo') {
      return reply({
        forecasts: [{
          city: '西湖区',
          casts: [{ date: TODAY, dayweather: '晴', nightweather: '多云', daytemp: '20', nighttemp: '11' }]
        }]
      });
    }
    if (pathname === '/v3/direction/walking') {
      return reply({ route: { paths: [{ distance: '1100', duration: '840', steps: [{ polyline: '120.145,30.27;120.15,30.26' }] }] } });
    }
    if (pathname === '/v3/direction/transit/integrated') {
      return reply({
        route: {
          transits: [{
            cost: '2.0', duration: '1260', distance: '3600',
            segments: [{ walking: { steps: [{ polyline: '120.142,30.275;120.146,30.27' }] }, bus: { buslines: [{ name: '地铁2号线(良渚--朝阳)', polyline: '120.146,30.27;120.15,30.26' }] } }]
          }]
        }
      });
    }
    if (pathname === '/v3/direction/driving') {
      return reply({ route: { taxi_cost: '16', paths: [{ distance: '3800', duration: '660', steps: [{ polyline: '120.142,30.275;120.15,30.26' }] }] } });
    }
    return new Response(JSON.stringify({ status: '0', info: 'UNKNOWN', infocode: '20000' }));
  };
}

function fakeProvider(prompts = []) {
  return {
    completeJSON: async prompt => {
      prompts.push(prompt);
      if (prompt.includes('人均花费')) return { spots: [], daily: { hotel: 0, food: 90, transport: 20 } };
      return NEARBY_SPOTS;
    }
  };
}

test('planner core builds nearby prompts and prepends origin-to-first-stop travel pair', () => {
  const origin = Core.normalizeOrigin({ name: '杭州市 · 西湖区文三路', city: '杭州市', lat: 30.275, lng: 120.142, radiusKm: 15 });
  assert.equal(origin.radiusKm, 15);
  assert.equal(Core.normalizeOrigin({}), null);

  const fullPrompt = Core.buildFullPlanPrompt({ dest: '杭州市', days: 1, origin, preferences: { pace: '轻松' } });
  assert.match(fullPrompt, /当前位于【杭州市 · 西湖区文三路】/);
  assert.match(fullPrompt, /周边约 15 公里/);
  assert.match(fullPrompt, /第1天上午第一站从当前位置出发/);

  const repairPrompt = Core.buildRepairPrompt({
    dest: '杭州市', days: 1, origin, existingSpots: NEARBY_SPOTS.slice(0, 2),
    missingSlots: [{ day: '第1天', period: '晚上' }]
  });
  assert.match(repairPrompt, /周边约 15 公里/);
  assert.match(repairPrompt, /第1天晚上/);

  const pairsWithOrigin = Core.travelPairs(NEARBY_SPOTS, origin);
  assert.equal(pairsWithOrigin[0].key, '当前位置→断桥残雪');
  assert.equal(pairsWithOrigin[0].isOrigin, true);
  assert.equal(pairsWithOrigin.length, 3);

  const pairsWithoutOrigin = Core.travelPairs(NEARBY_SPOTS);
  assert.equal(pairsWithoutOrigin.length, 2);
});

test('wgs84ToGcj02 shifts coordinates in China and leaves foreign coordinates unchanged', () => {
  const hangzhou = wgs84ToGcj02(30.275, 120.142);
  assert.ok(Math.abs(hangzhou.lat - 30.275) > 0.0001 || Math.abs(hangzhou.lng - 120.142) > 0.0001);
  const paris = wgs84ToGcj02(48.8566, 2.3522);
  assert.deepEqual(paris, { lat: 48.8566, lng: 2.3522 });
});

test('POST /api/geocode/reverse resolves city, handles municipalities, caches and validates inputs', async () => {
  const calls = [];
  const app = await signIn(createApp({ config: { amapIntervalMs: 0 }, fetchImpl: fakeAmap(calls) }), { amapKey: AMAP_KEY });

  const hzRes = await app.fetch(post('/api/geocode/reverse', { lat: 30.275, lng: 120.142, coordType: 'wgs84' }));
  assert.equal(hzRes.status, 200);
  const { location: hz } = await hzRes.json();
  assert.equal(hz.city, '杭州市');
  assert.equal(hz.district, '西湖区');
  assert.equal(hz.adcode, '330106');
  assert.equal(hz.coordType, 'gcj02');
  assert.match(hz.name, /杭州市 · 西湖区文三路/);

  // 相同坐标走缓存，不再重复调高德
  await app.fetch(post('/api/geocode/reverse', { lat: 30.275, lng: 120.142, coordType: 'wgs84' }));
  assert.equal(calls.filter(c => c.pathname === '/v3/geocode/regeo').length, 1);

  // 直辖市 city 为 [] 时回退到 province
  const bjRes = await app.fetch(post('/api/geocode/reverse', { lat: 39.934, lng: 116.454, coordType: 'gcj02' }));
  const { location: bj } = await bjRes.json();
  assert.equal(bj.city, '北京市');
  assert.equal(bj.district, '朝阳区');

  const badCoord = await app.fetch(post('/api/geocode/reverse', { lat: 95, lng: 120 }));
  assert.equal(badCoord.status, 400);

  const noKeyApp = await signIn(createApp({}));
  const noKey = await noKeyApp.fetch(post('/api/geocode/reverse', { lat: 30.275, lng: 120.142 }));
  assert.equal(noKey.status, 400);
  assert.match((await noKey.json()).error.message, /高德 Key/);
});

test('POST /api/plan with GPS origin resolves address, weather and current-location-to-first-stop leg', async () => {
  const prompts = [];
  const calls = [];
  const app = await signIn(createApp({
    config: { amapIntervalMs: 0 },
    providerFactory: () => fakeProvider(prompts),
    fetchImpl: fakeAmap(calls)
  }), { model: MODEL, amapKey: AMAP_KEY });

  const res = await app.fetch(post('/api/plan', {
    days: 1,
    startDate: TODAY,
    origin: { lat: 30.275, lng: 120.142, coordType: 'wgs84', radiusKm: 5 },
    preferences: { transport: '公共交通优先' }
  }));
  assert.equal(res.status, 200);
  const { trip } = await res.json();
  assert.equal(trip.dest, '杭州市');
  assert.equal(trip.adcode, '330106');
  assert.equal(trip.origin.radiusKm, 5);
  assert.equal(trip.origin.city, '杭州市');
  assert.match(trip.title, /周边 5km · 1日微旅行/);
  assert.match(prompts[0], /周边约 5 公里/);
  assert.match(prompts[0], /天气预报：第1天 晴转多云 11~20℃/);
  // 第一站包含从当前位置出发的真实路线（距断桥约 1.4km，自动按步行规划）
  assert.ok(trip.legs['当前位置→断桥残雪'], '应计算当前位置到第1天首站的路线');
  assert.equal(trip.legs['当前位置→断桥残雪'].mode, 'walk');
  assert.equal(trip.legs['当前位置→断桥残雪'].minutes, 14);
});

test('POST /api/plan with manual nearby location resolves landmark coordinates via forward geocode fallback', async () => {
  const prompts = [];
  const app = await signIn(createApp({
    config: { amapIntervalMs: 0 },
    providerFactory: () => fakeProvider(prompts),
    fetchImpl: fakeAmap()
  }), { model: MODEL, amapKey: AMAP_KEY });

  const res = await app.fetch(post('/api/plan', {
    days: 1,
    origin: { name: '西溪湿地', radiusKm: 15 },
    preferences: { transport: '打车优先' }
  }));
  assert.equal(res.status, 200);
  const { trip } = await res.json();
  assert.equal(trip.dest, '杭州市');
  assert.equal(trip.origin.name, '西溪湿地');
  assert.equal(trip.origin.lat, 30.268);
  assert.equal(trip.origin.lng, 120.064);
  assert.equal(trip.legs['当前位置→断桥残雪'].mode, 'taxi');
  assert.equal(trip.legs['当前位置→断桥残雪'].cost, 16);
});

test('nearby mode validates days <= 3, radius range, and works without amap key', async () => {
  const app = await signIn(createApp({
    providerFactory: () => fakeProvider()
  }), { model: MODEL });

  const tooManyDays = await app.fetch(post('/api/plan', { days: 4, origin: { name: '杭州西湖', radiusKm: 15 } }));
  assert.equal(tooManyDays.status, 400);
  assert.match((await tooManyDays.json()).error.message, /1 到 3/);

  const badRadius = await app.fetch(post('/api/plan', { days: 1, origin: { name: '杭州西湖', radiusKm: 200 } }));
  assert.equal(badRadius.status, 400);

  const halfCoord = await app.fetch(post('/api/plan', { days: 1, origin: { name: '杭州西湖', lat: 30.2 } }));
  assert.equal(halfCoord.status, 400);

  const noAmap = await app.fetch(post('/api/plan', { days: 1, origin: { name: '杭州西湖', radiusKm: 50 } }));
  assert.equal(noAmap.status, 200);
  const { trip } = await noAmap.json();
  assert.equal(trip.origin.name, '杭州西湖');
  assert.equal(trip.origin.radiusKm, 50);
});

test('TripModel retains origin-to-first-stop leg and drops it when first stop changes', () => {
  const context = { window: {} };
  vm.runInNewContext(fs.readFileSync(new URL('./public/trip-model.js', import.meta.url), 'utf8'), context);
  const model = context.window.TripModel.create(Core);
  const trip = {
    id: 'nearby-1',
    dest: '杭州市',
    title: '文三路 周边 15km · 1日微旅行',
    days: 1,
    origin: { name: '文三路', lat: 30.275, lng: 120.142, radiusKm: 15 },
    spots: NEARBY_SPOTS,
    legs: {
      '当前位置→断桥残雪': { mode: 'transit', minutes: 21 },
      '断桥残雪→孤山公园': { mode: 'walk', minutes: 10 }
    }
  };
  const kept = model.update(trip);
  assert.equal(kept.legs['当前位置→断桥残雪'].minutes, 21);
  assert.equal(kept.legs['断桥残雪→孤山公园'].minutes, 10);

  const removedFirst = model.update(kept, kept.spots.slice(1));
  assert.equal(removedFirst.legs['当前位置→断桥残雪'], undefined);
});

test('NearbyView error messages guide users to manually enter their location', () => {
  const context = { window: { isSecureContext: true }, document: { querySelector: () => null } };
  vm.runInNewContext(fs.readFileSync(new URL('./public/nearby-view.js', import.meta.url), 'utf8'), context);
  const { describeGeoError } = context.window.NearbyView;
  assert.match(describeGeoError({ code: 1 }), /权限被拒绝.*手动输入/);
  assert.match(describeGeoError({ code: 2 }), /获取不到.*手动输入/);
  assert.match(describeGeoError({ code: 3 }), /超时.*手动输入/);
});
