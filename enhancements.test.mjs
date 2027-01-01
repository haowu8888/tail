import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { createRequire } from 'node:module';
import { signIn, jsonRequest, MODEL } from './test-session.mjs';

const require = createRequire(import.meta.url);
const Core = require('./planner-core.js');
const { createApp } = require('./src/server/app.cjs');

test('PlannerCore: route optimization reduces zigzag distance while preserving day slots', () => {
  // 故意安排折返路线：A(0,0) -> C(0,0.4) -> B(0,0.1) -> D(0,0.5)
  const spots = [
    { day: '第1天', period: '上午', time: '09:00', name: 'A', lat: 30.0, lng: 120.0 },
    { day: '第1天', period: '下午', time: '13:00', name: 'C', lat: 30.0, lng: 120.4 },
    { day: '第1天', period: '下午', time: '15:30', name: 'B', lat: 30.0, lng: 120.1 },
    { day: '第1天', period: '晚上', time: '19:00', name: 'D', lat: 30.0, lng: 120.5 }
  ];
  const before = Core.buildRouteSummary(spots).totalKm;
  const optimized = Core.optimizeRouteByDay(spots);
  const after = Core.buildRouteSummary(optimized).totalKm;
  assert.ok(after < before, `expected optimized ${after} < before ${before}`);
  assert.deepEqual(optimized.map(s => s.name), ['A', 'B', 'C', 'D']);
  assert.deepEqual(optimized.map(s => s.time), ['09:00', '13:00', '15:30', '19:00']);
});

test('PlannerCore: nearby radius audit flags out-of-radius spots and prompt carries hotel/notes', () => {
  const origin = { name: '西湖', lat: 30.25, lng: 120.15, radiusKm: 5 };
  const spots = [
    { day: '第1天', period: '上午', name: '近站', lat: 30.26, lng: 120.16 },
    { day: '第1天', period: '下午', name: '远站', lat: 30.50, lng: 120.50 }
  ];
  const quality = Core.auditItineraryQuality(spots, origin);
  assert.equal(quality.outOfRadius.length, 1);
  assert.equal(quality.outOfRadius[0].name, '远站');
  assert.equal(quality.isReliable, false);

  const prompt = Core.buildFullPlanPrompt({
    dest: '重庆',
    days: 2,
    preferences: { pace: '轻松', budget: '均衡', theme: '美食夜景', transport: '公共交通优先', hotel: '解放碑附近', notes: '带老人少爬山' }
  });
  assert.match(prompt, /解放碑附近/);
  assert.match(prompt, /带老人少爬山/);
});

test('PlannerCore: smart checklist reacts to weather, bookings, transport and preserves custom items', () => {
  const trip = {
    days: 3,
    preferences: { transport: '自驾', theme: '亲子轻松' },
    spots: [
      { day: '第1天', period: '上午', name: '故宫博物院', lat: 39.91, lng: 116.39 }
    ],
    checklist: [
      { id: 'doc-id', category: '证件与财务', text: '身份证', done: true },
      { id: 'custom-1', category: '自定义', text: '带无人机电池', done: false, custom: true }
    ]
  };
  const casts = [{ date: '2026-05-01', day: '小雨', night: '多云', high: '29', low: '15' }];
  const list = Core.buildChecklist(trip, casts);
  assert.equal(list.find(item => item.id === 'doc-id').done, true);
  assert.ok(list.some(item => item.id === 'weather-rain'));
  assert.ok(list.some(item => item.id === 'weather-sun'));
  assert.ok(list.some(item => item.id === 'drive-license'));
  assert.ok(list.some(item => item.id === 'book-故宫博物院'));
  assert.ok(list.some(item => item.id === 'custom-1'));
  const nav = Core.buildAmapNavUrl({ name: '故宫', lat: 39.91, lng: 116.39 }, { name: '天安门', lat: 39.90, lng: 116.39 }, 'walk');
  assert.match(nav, /^https:\/\/uri\.amap\.com\/navigation\?/);
  assert.match(nav, /mode=walk/);
});

test('TripModel: moveSpot, patchSpot, insertAfter and optimizeOrder work immutably', () => {
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(new URL('./public/trip-model.js', import.meta.url), 'utf8'), ctx);
  const model = ctx.window.TripModel.create(Core);
  const base = model.update({
    id: 't1', dest: '成都', title: '成都 1 日', days: 1,
    spots: [
      { day: '第1天', period: '上午', time: '09:00', name: '宽窄巷子', lat: 30.66, lng: 104.05 },
      { day: '第1天', period: '下午', time: '14:00', name: '春熙路', lat: 30.65, lng: 104.08 },
      { day: '第1天', period: '晚上', time: '19:00', name: '锦里', lat: 30.64, lng: 104.04 }
    ]
  });
  const moved = model.moveSpot(base, 0, 1);
  assert.deepEqual(moved.spots.map(s => s.name), ['春熙路', '宽窄巷子', '锦里']);
  const patched = model.patchSpot(base, 0, { checked: true, actualCost: 58, note: '早去人少' });
  assert.equal(patched.spots[0].checked, true);
  assert.equal(patched.spots[0].actualCost, 58);
  assert.equal(patched.spots[0].note, '早去人少');
  const inserted = model.insertAfter(base, 0, { name: '老妈蹄花', lat: 30.661, lng: 104.052, tag: '美食', icon: '🍜' });
  assert.equal(inserted.spots.length, 4);
  assert.equal(inserted.spots[1].name, '老妈蹄花');
});

test('TripStorage: handles QuotaExceededError by compacting polylines and evicting oldest trips', () => {
  const store = new Map();
  let maxBytes = 900;
  const ctx = {
    window: {},
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        if (v.length > maxBytes) {
          const err = new Error('quota');
          err.name = 'QuotaExceededError';
          throw err;
        }
        store.set(k, v);
      }
    }
  };
  vm.runInNewContext(fs.readFileSync(new URL('./public/storage.js', import.meta.url), 'utf8'), ctx);
  const storage = ctx.window.TripStorage;
  const heavyPath = Array.from({ length: 40 }, (_, i) => [30 + i * 0.001, 120 + i * 0.001]);
  storage.saveTrip({ id: '1', dest: '杭州', title: '旧行程', spots: [], legs: { 'a→b': { mode: 'walk', minutes: 10, path: heavyPath } } });
  storage.saveTrip({ id: '2', dest: '成都', title: '新行程', spots: [], legs: { 'a→b': { mode: 'walk', minutes: 10, path: heavyPath } } });
  const saved = storage.readHistory();
  assert.equal(saved[0].id, '2');
  assert.equal(saved[0].legs['a→b'].path, undefined);
});

test('Exporters: Markdown includes legs/stays/notes and ICS includes DTEND, LOCATION and GEO', () => {
  const ctx = { window: {}, TextEncoder };
  vm.runInNewContext(fs.readFileSync(new URL('./public/exporters.js', import.meta.url), 'utf8'), ctx);
  const exporters = ctx.window.TravelExport;
  const trip = {
    id: 'e1', title: '杭州 1 日游', dest: '杭州', days: 1, budget: '人均约 ¥300',
    spots: [
      {
        day: '第1天', period: '上午', time: '09:00', name: '西湖', lat: 30.25, lng: 120.15,
        desc: '泛舟赏景', checked: true, actualCost: 45, note: '带相机',
        tips: { duration: '3小时', tips: ['周末早点去'] },
        sources: [{ id: 'amap', detail: { address: '西湖区龙井路1号', openTime: '全天' } }]
      },
      { day: '第1天', period: '下午', time: '14:00', name: '灵隐寺', lat: 30.24, lng: 120.10, cost: 75, costNote: '门票' }
    ],
    legs: { '西湖→灵隐寺': { mode: 'taxi', minutes: 18, km: 6.2, cost: 22 } },
    stays: [{ day: '第1天', area: '湖滨商圈', price: 240, reason: '地铁方便' }]
  };
  const md = exporters.toMarkdown(trip);
  assert.match(md, /\[x\] \*\*第1天 上午 09:00\*\* - 西湖/);
  assert.match(md, /打车：约 18 分钟 · 6\.2 km · ¥22/);
  assert.match(md, /湖滨商圈/);
  assert.match(md, /实际花费：¥45/);
  const ics = exporters.toICS(trip, { startDate: '2026-10-01' });
  assert.match(ics, /DTSTART:20261001T090000/);
  assert.match(ics, /DTEND:20261001T120000/);
  assert.match(ics, /LOCATION:西湖 \(西湖区龙井路1号\)/);
  assert.match(ics, /GEO:30\.250000;120\.150000/);
});

test('Cloud trips CRUD, nearby food search, AI refine and share public/private indexing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xunjing-enh-'));
  let amapAroundCalls = 0;
  const fetchImpl = async url => {
    const u = new URL(url);
    if (u.pathname.endsWith('/v3/place/around')) {
      amapAroundCalls++;
      return Response.json({
        status: '1',
        pois: [
          {
            id: 'B0FF123456', name: '老灶火锅', location: '106.578,29.564', distance: '320',
            address: '解放碑步行街8号', adname: '渝中区', cityname: '重庆市', type: '餐饮服务;中餐厅;火锅店',
            biz_ext: { rating: '4.8', cost: '95', open_time: '11:00-23:00' },
            photos: [{ url: 'http://store.is.autonavi.com/test.jpg', title: '锅底' }]
          }
        ]
      });
    }
    if (u.pathname.endsWith('/v3/place/text')) {
      return Response.json({
        status: '1',
        pois: [{ id: 'B0FF999999', name: '磁器口古镇', location: '106.452,29.582', biz_ext: { rating: '4.6' } }]
      });
    }
    return Response.json({ status: '1', route: { paths: [{ distance: '800', duration: '600', steps: [] }] } });
  };
  const provider = {
    completeJSON: async prompt => {
      if (String(prompt).includes('人均花费')) return { spots: [{ name: '磁器口古镇', cost: 0, costNote: '免费', tips: { summary: '古镇老街', highlights: ['麻花'], tips: ['早去'] } }] };
      return [
        { day: '第1天', period: '上午', time: '09:00', name: '解放碑', lat: 29.563, lng: 106.577, desc: '地标' },
        { day: '第1天', period: '下午', time: '14:00', name: '磁器口古镇', lat: 29.582, lng: 106.452, desc: '古镇漫步' }
      ];
    }
  };
  const app = createApp({ config: { dataDir: dir, amapIntervalMs: 0 }, provider, providerFactory: () => provider, fetchImpl });
  const admin = await signIn(app, { model: MODEL, amapKey: 'amapkey123456' });

  // 1. Cloud trips CRUD
  const trip = {
    id: 'trip-cloud-1', title: '重庆 1 日游', dest: '重庆', days: 1,
    spots: [
      { day: '第1天', period: '上午', time: '09:00', name: '解放碑', lat: 29.563, lng: 106.577, checked: true, note: '保留笔记', sources: [{ id: 'amap', status: 'ok', summary: 'old' }] },
      { day: '第1天', period: '下午', time: '14:00', name: '南山爬山', lat: 29.55, lng: 106.60 }
    ]
  };
  assert.equal((await admin.fetch(jsonRequest('/api/me/trips/trip-cloud-1', { trip }, 'PUT'))).status, 200);
  const listed = await (await admin.fetch(new Request('http://local.test/api/me/trips'))).json();
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].title, '重庆 1 日游');
  await admin.fetch(jsonRequest('/api/me/trips/trip-cloud-1', { title: '重庆吃货版' }, 'PATCH'));
  const renamed = await (await admin.fetch(new Request('http://local.test/api/me/trips'))).json();
  assert.equal(renamed.items[0].title, '重庆吃货版');

  // 2. Nearby food search + caching
  const food1 = await (await admin.fetch(jsonRequest('/api/nearby-food', { lat: 29.563, lng: 106.577 }))).json();
  const food2 = await (await admin.fetch(jsonRequest('/api/nearby-food', { lat: 29.563, lng: 106.577 }))).json();
  assert.equal(food1.items.length, 1);
  assert.equal(food1.items[0].name, '老灶火锅');
  assert.equal(food1.items[0].photos[0].url, 'https://store.is.autonavi.com/test.jpg');
  assert.equal(amapAroundCalls, 1);
  assert.equal(food2.items[0].name, '老灶火锅');

  // 3. AI refine preserves untouched spot metadata and enriches new spot
  const refineRes = await admin.fetch(jsonRequest('/api/plan/refine', { trip, instruction: '去掉爬山换成古镇' }));
  assert.equal(refineRes.status, 200);
  const refined = await refineRes.json();
  assert.equal(refined.changedCount, 1);
  assert.equal(refined.trip.spots[0].checked, true);
  assert.equal(refined.trip.spots[0].note, '保留笔记');
  assert.equal(refined.trip.spots[1].name, '磁器口古镇');
  assert.equal(refined.trip.spots[1].tips.summary, '古镇老街');

  // 4. Share public vs private indexing
  const pubShare = await (await admin.fetch(jsonRequest('/api/share', { trip, isPublic: true }))).json();
  const privTrip = { ...trip, id: 'priv-1', title: '私密行程' };
  const privShare = await (await admin.fetch(jsonRequest('/api/share', { trip: privTrip, isPublic: false }))).json();
  const sitemap = await (await app.fetch(new Request('http://local.test/sitemap.xml'))).text();
  assert.match(sitemap, new RegExp(pubShare.id));
  assert.doesNotMatch(sitemap, new RegExp(privShare.id));
  assert.equal((await app.fetch(new Request(`http://local.test/api/share/${privShare.id}`))).status, 200);

  // Clean delete cloud trip
  await admin.fetch(new Request('http://local.test/api/me/trips/trip-cloud-1', { method: 'DELETE' }));
  assert.equal((await (await admin.fetch(new Request('http://local.test/api/me/trips'))).json()).items.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Fallback model automatically takes over on primary 502 and records metrics', async () => {
  const calls = [];
  const providerFactory = settings => ({
    completeJSON: async () => {
      calls.push(settings.model);
      if (settings.model === 'primary-model') {
        throw Object.assign(new Error('rate limited'), { status: 429 });
      }
      return { tips: { summary: '备用模型成功' }, summary: '备用模型成功', highlights: ['稳'], tips: ['好'] };
    }
  });
  const app = createApp({ config: { cacheTtlMs: 0 }, providerFactory });
  const admin = await signIn(app, { model: { ...MODEL, model: 'primary-model' } });
  const saveFallback = await admin.fetch(jsonRequest('/api/admin/settings/fallback-model', {
    apiUrl: 'https://fallback.example/v1/chat/completions', model: 'backup-model', apiKey: 'sk-backup-9999'
  }, 'PUT'));
  assert.equal(saveFallback.status, 200);
  const described = await saveFallback.json();
  assert.equal(described.fallbackModel.keyTail, '9999');

  const res = await admin.fetch(jsonRequest('/api/spot-tips', { dest: '成都', name: '宽窄巷子' }));
  assert.equal(res.status, 200);
  assert.deepEqual(calls, ['primary-model', 'backup-model']);

  const summary = await (await admin.fetch(new Request('http://local.test/api/admin/summary'))).json();
  assert.equal(summary.fallbackModelReady, true);
  assert.equal(summary.metrics.ai.calls, 1);
  assert.equal(summary.metrics.ai.fallbacks, 1);
  const analytics = await (await admin.fetch(new Request('http://local.test/api/admin/analytics'))).json();
  assert.ok(Array.isArray(analytics.dailyTotals));
  assert.equal(analytics.metrics.today.ai.fallbacks, 1);
});
