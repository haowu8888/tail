import assert from 'node:assert/strict';
import test from 'node:test';
import { signIn, MODEL } from './test-session.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadConfig } = require('./src/server/config.cjs');
const { createApp } = require('./src/server/app.cjs');

test('loadConfig ignores server-side model settings so only the admin settings reach the model', async () => {
  const config = loadConfig({ AI_API_KEY: 'server-key', AI_API_URL: 'https://api.example.test/chat/completions', AI_MODEL: 'demo' });
  assert.equal(config.apiKey, undefined);
  assert.equal(config.apiUrl, undefined);
  assert.equal(config.model, undefined);
  const response = await (await signIn(createApp({ config }))).fetch(new Request('http://local/api/plan', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dest: '北京', days: 1 })
  }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error.message, /后台配置模型/);
});

test('POST /api/plan repairs incomplete model output before returning trip', async () => {
  const calls = [];
  const app = (await signIn(createApp({
    config: { publicDir: new URL('./public/', import.meta.url).pathname },
    provider: {
      async completeJSON(prompt) {
        if (String(prompt).includes('人均花费')) return { spots: [] };
        calls.push(prompt);
        if (calls.length === 1) {
          return [
            { day: '第1天', period: '上午', time: '09:00', name: '解放碑', lat: 29.563, lng: 106.577, tag: '地标', icon: '📍', desc: '城市中心', alts: ['洪崖洞'] }
          ];
        }
        return [
          { day: '第1天', period: '下午', time: '14:00', name: '磁器口', lat: 29.581, lng: 106.45, tag: '古镇', icon: '🏮', desc: '老街烟火', alts: ['山城步道'] },
          { day: '第1天', period: '晚上', time: '19:00', name: '洪崖洞', lat: 29.562, lng: 106.585, tag: '夜景', icon: '🌃', desc: '夜景地标', alts: ['南滨路'] }
        ];
      }
    }
  })));

  const res = await app.fetch(new Request('http://local.test/api/plan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dest: '重庆', days: 1, preferences: { pace: '标准', budget: '均衡', theme: '美食夜景', transport: '公共交通优先' } })
  }));
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(body.trip.spots.length, 3);
  assert.deepEqual(body.trip.spots.map(spot => spot.period), ['上午', '下午', '晚上']);
});

test('POST /api/plan rejects still-incomplete plans without fake success', async () => {
  const app = (await signIn(createApp({
    config: { publicDir: new URL('./public/', import.meta.url).pathname },
    provider: {
      async completeJSON() {
        return [{ day: '第1天', period: '上午', name: '解放碑', lat: 29.563, lng: 106.577 }];
      }
    }
  })));

  const res = await app.fetch(new Request('http://local.test/api/plan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dest: '重庆', days: 1 })
  }));
  const body = await res.json();

  assert.equal(res.status, 502);
  assert.equal(body.error.code, 'INCOMPLETE_PLAN');
  assert.deepEqual(body.error.details.missingSlots.map(slot => slot.period), ['下午', '晚上']);
});

test('POST /api/plan caches equivalent requests', async () => {
  let calls = 0;
  const app = (await signIn(createApp({
    config: { publicDir: new URL('./public/', import.meta.url).pathname, cacheTtlMs: 60_000 },
    provider: {
      async completeJSON(prompt) {
        if (String(prompt).includes('人均花费')) return { spots: [] };
        calls += 1;
        return [
          { day: '第1天', period: '上午', name: 'A', lat: 29.1, lng: 106.1 },
          { day: '第1天', period: '下午', name: 'B', lat: 29.2, lng: 106.2 },
          { day: '第1天', period: '晚上', name: 'C', lat: 29.3, lng: 106.3 }
        ];
      }
    }
  })));
  const requestBody = JSON.stringify({ dest: '重庆', days: 1 });

  await app.fetch(new Request('http://local.test/api/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: requestBody }));
  const res = await app.fetch(new Request('http://local.test/api/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: requestBody }));
  const body = await res.json();

  assert.equal(calls, 1);
  assert.equal(body.cached, true);
});

test('POST /api/plan rate limits abusive clients', async () => {
  const app = (await signIn(createApp({
    config: { publicDir: new URL('./public/', import.meta.url).pathname, rateLimitMax: 1, rateLimitWindowMs: 60_000, cacheTtlMs: 0 },
    provider: {
      async completeJSON() {
        return [
          { day: '第1天', period: '上午', name: 'A', lat: 29.1, lng: 106.1 },
          { day: '第1天', period: '下午', name: 'B', lat: 29.2, lng: 106.2 },
          { day: '第1天', period: '晚上', name: 'C', lat: 29.3, lng: 106.3 }
        ];
      }
    }
  })));

  await app.fetch(new Request('http://local.test/api/plan', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '1.2.3.4' }, body: JSON.stringify({ dest: '重庆', days: 1 }) }));
  const res = await app.fetch(new Request('http://local.test/api/plan', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '1.2.3.4' }, body: JSON.stringify({ dest: '成都', days: 1 }) }));
  const body = await res.json();

  assert.equal(res.status, 429);
  assert.equal(body.error.code, 'RATE_LIMITED');
});

test('POST /api/plan includes explicit estimated route summary', async () => {
  const app = (await signIn(createApp({
    config: { publicDir: new URL('./public/', import.meta.url).pathname, cacheTtlMs: 0 },
    provider: {
      async completeJSON() {
        return [
          { day: '第1天', period: '上午', name: 'A', lat: 29.1, lng: 106.1 },
          { day: '第1天', period: '下午', name: 'B', lat: 29.2, lng: 106.2 },
          { day: '第1天', period: '晚上', name: 'C', lat: 29.3, lng: 106.3 }
        ];
      }
    }
  })));

  const res = await app.fetch(new Request('http://local.test/api/plan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dest: '重庆', days: 1 })
  }));
  const body = await res.json();

  assert.equal(body.trip.route.mode, 'estimated');
  assert.equal(body.trip.route.legs.length, 2);
  assert.equal(body.trip.route.totalKm > 0, true);
});

test('POST /api/plan enriches spots with review data sources', async () => {
  const app = (await signIn(createApp({
    config: {
      publicDir: new URL('./public/', import.meta.url).pathname,
      cacheTtlMs: 0,
      amapWebKey: 'ignored-server-key'
    },
    fetchImpl: async url => {
      assert.equal(url.searchParams.get('key'), 'pageamapkey01');
      return new Response(JSON.stringify({
        status: '1',
        pois: [{
          name: 'A',
          address: 'Test address',
          type: 'Scenic',
          location: '106.1,29.1',
          biz_ext: { rating: '4.7', cost: '85.00' }
        }]
      }), { status: 200 });
    },
    provider: {
      async completeJSON() {
        return [
          { day: 'day 1', period: 'morning', name: 'A', lat: 29.1, lng: 106.1 },
          { day: 'day 1', period: 'afternoon', name: 'B', lat: 29.2, lng: 106.2 },
          { day: 'day 1', period: 'evening', name: 'C', lat: 29.3, lng: 106.3 }
        ];
      }
    }
  }), { amapKey: 'pageamapkey01' }));

  const res = await app.fetch(new Request('http://local.test/api/plan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dest: '閲嶅簡', days: 1 })
  }));
  const text = await res.text();
  assert.equal(text.includes('pageamapkey01'), false);
  const body = JSON.parse(text);
  const sources = body.trip.spots[0].sources;

  assert.equal(res.status, 200);
  assert.equal(sources.find(source => source.id === 'amap').rating, '4.7');
  assert.equal(sources.find(source => source.id === 'amap').cost, '85');
  assert.equal(sources.find(source => source.id === 'amap').href, 'https://uri.amap.com/marker?position=106.1%2C29.1&name=A');
  assert.equal(sources.find(source => source.id === 'xiaohongshu').status, 'unconfigured');
  assert.equal(sources.find(source => source.id === 'dianping').status, 'unconfigured');
});

test('POST /api/plan calls configured Xiaohongshu and Dianping source APIs', async () => {
  const requested = [];
  const app = (await signIn(createApp({
    config: {
      publicDir: new URL('./public/', import.meta.url).pathname,
      cacheTtlMs: 0,
      xhsSearchApiUrl: 'https://source.local/xhs',
      xhsApiToken: 'xhs-token',
      dianpingSearchApiUrl: 'https://source.local/dianping',
      dianpingApiToken: 'dianping-token'
    },
    fetchImpl: async (url, options = {}) => {
      requested.push({ url, authorization: options.headers?.authorization });
      const sourceName = url.pathname.includes('xhs') ? 'xhs result' : 'dianping result';
      return new Response(JSON.stringify({
        items: [{ name: sourceName, rating: '4.8', href: 'https://source.local/item', summary: sourceName }]
      }), { status: 200 });
    },
    provider: {
      async completeJSON() {
        return [
          { day: 'day 1', period: 'morning', name: 'A', lat: 29.1, lng: 106.1 },
          { day: 'day 1', period: 'afternoon', name: 'B', lat: 29.2, lng: 106.2 },
          { day: 'day 1', period: 'evening', name: 'C', lat: 29.3, lng: 106.3 }
        ];
      }
    }
  })));

  const res = await app.fetch(new Request('http://local.test/api/plan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dest: 'Chongqing', days: 1 })
  }));
  const body = await res.json();
  const sources = body.trip.spots[0].sources;

  assert.equal(res.status, 200);
  assert.equal(sources.find(source => source.id === 'xiaohongshu').rating, '4.8');
  assert.equal(sources.find(source => source.id === 'dianping').rating, '4.8');
  assert.equal(requested.filter(item => item.authorization === 'Bearer xhs-token').length, 3);
  assert.equal(requested.filter(item => item.authorization === 'Bearer dianping-token').length, 3);
});

test('POST /api/plan/stream emits progress and result events', async () => {
  const app = (await signIn(createApp({
    config: { publicDir: new URL('./public/', import.meta.url).pathname, cacheTtlMs: 0 },
    provider: {
      async completeJSON() {
        return [
          { day: '第1天', period: '上午', name: 'A', lat: 29.1, lng: 106.1 },
          { day: '第1天', period: '下午', name: 'B', lat: 29.2, lng: 106.2 },
          { day: '第1天', period: '晚上', name: 'C', lat: 29.3, lng: 106.3 }
        ];
      }
    }
  })));

  const res = await app.fetch(new Request('http://local.test/api/plan/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dest: '重庆', days: 1 })
  }));
  const text = await res.text();

  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  assert.match(text, /event: progress/);
  assert.match(text, /event: result/);
});

test('GET /manifest.webmanifest serves PWA manifest', async () => {
  const app = (await signIn(createApp({
    config: { publicDir: new URL('./public/', import.meta.url).pathname },
    provider: { async completeJSON() { return []; } }
  })));

  const res = await app.fetch(new Request('http://local.test/manifest.webmanifest'));
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.name, '寻境智能旅行手账');
});

test('amap errors surface the reason and dotted spot names fall back to their parts', async () => {
  const { createSourceEnricher } = require('./src/server/review-sources.cjs');
  const spot = { name: '西湖风景名胜区·断桥残雪', day: '第1天', period: '上午' };
  const denied = createSourceEnricher({}, async () => Response.json({ status: '0', info: 'USERKEY_PLAT_NOMATCH', infocode: '10009' }));
  const [failed] = (await denied.enrichTrip({ dest: '杭州', spots: [spot] }, { amapKey: 'webjskey01' })).spots;
  const amapFailed = failed.sources.find(source => source.id === 'amap');
  assert.equal(amapFailed.status, 'error');
  assert.match(amapFailed.summary, /Web服务.*USERKEY_PLAT_NOMATCH 10009/);
  const keywords = [];
  const found = createSourceEnricher({}, async url => {
    keywords.push(url.searchParams.get('keywords'));
    assert.equal(url.searchParams.get('city'), '杭州');
    const hit = url.searchParams.get('keywords') === '断桥残雪';
    return Response.json({ status: '1', count: hit ? '1' : '0', pois: hit ? [{ name: '断桥残雪', location: '120.15,30.26', biz_ext: { rating: '4.8', cost: [] } }] : [] });
  });
  const [ok] = (await found.enrichTrip({ dest: '杭州', spots: [spot] }, { amapKey: 'webservicekey' })).spots;
  assert.deepEqual(keywords, ['西湖风景名胜区·断桥残雪', '断桥残雪']);
  const amap = ok.sources.find(source => source.id === 'amap');
  assert.equal(amap.rating, '4.8');
  assert.equal(amap.cost, '');
});

test('amap lookups queue, retry rate limits and keep photos, hours and tags', async () => {
  const { createSourceEnricher } = require('./src/server/review-sources.cjs');
  let calls = 0;
  let active = 0;
  let maxActive = 0;
  const enricher = createSourceEnricher({ amapIntervalMs: 0 }, async () => {
    calls++;
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    if (calls === 1) return Response.json({ status: '0', info: 'CUQPS_HAS_EXCEEDED_THE_LIMIT', infocode: '10021' });
    return Response.json({ status: '1', pois: [{
      name: '楼外楼', location: '120.14,30.25', adname: '西湖区', address: '孤山路30号', keytag: '浙菜', business_area: '西湖', cityname: '杭州市',
      tel: '0571-1;0571-2;0571-3', tag: '东坡肉,西湖醋鱼,东坡肉',
      photos: [{ title: [], url: 'http://store.is.autonavi.com/showpic/a' }, { title: '门头', url: 'javascript:alert(1)' }],
      biz_ext: { rating: '4.6', cost: '155.00', opentime2: '周一至周日 10:30-14:00' }
    }] });
  });
  const spots = ['楼外楼', '灵隐寺'].map(name => ({ name, day: '第1天', period: '上午' }));
  const trip = await enricher.enrichTrip({ dest: '杭州', spots }, { amapKey: 'webservicekey' });
  assert.equal(maxActive, 1);
  assert.equal(calls, 3);
  const amap = trip.spots[0].sources.find(source => source.id === 'amap');
  assert.equal(amap.status, 'ok');
  assert.deepEqual(JSON.parse(JSON.stringify(amap.detail)), {
    name: '楼外楼', rating: '4.6', cost: '155', openTime: '周一至周日 10:30-14:00', tel: '0571-1 / 0571-2',
    address: '西湖区 · 孤山路30号', area: '西湖', city: '杭州市', category: '浙菜', tags: ['东坡肉', '西湖醋鱼'],
    photos: [{ url: 'https://store.is.autonavi.com/showpic/a', title: '' }]
  });
});

test('spot tips use page model settings, trim fields and cache repeated requests', async () => {
  const prompts = [];
  const app = (await signIn(createApp({ config: {}, providerFactory: () => ({ completeJSON: async prompt => {
    prompts.push(prompt);
    return { summary: '千年古刹', highlights: ['飞来峰造像', '', 3], tips: ['早上人少'], duration: '2-3 小时', bestTime: '清晨', suitable: '人文爱好者', extra: 'x' };
  } }) }), { model: MODEL }));
  const body = { dest: '杭州', name: '灵隐寺', category: '寺庙' };
  const request = () => new Request('http://local/api/spot-tips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const first = await (await app.fetch(request())).json();
  assert.deepEqual(first.tips, { summary: '千年古刹', highlights: ['飞来峰造像'], tips: ['早上人少'], duration: '2-3 小时', bestTime: '清晨', suitable: '人文爱好者' });
  await app.fetch(request());
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /灵隐寺.*寺庙/);
  assert.match(prompts[0], /不要编造/);
  const missing = await app.fetch(new Request('http://local/api/spot-tips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dest: '杭州' }) }));
  assert.equal(missing.status, 400);
});

test('plan generation also fills tips, per-spot cost and a budget estimate', async () => {
  const prompts = [];
  const SPOTS = [
    { day: '第1天', period: '上午', name: '鲁迅故里', lat: 30.0, lng: 120.58 },
    { day: '第1天', period: '下午', name: '沈园', lat: 30.0, lng: 120.59 },
    { day: '第1天', period: '晚上', name: '仓桥直街', lat: 30.0, lng: 120.57 },
    { day: '第2天', period: '上午', name: '东湖', lat: 30.0, lng: 120.66 },
    { day: '第2天', period: '下午', name: '兰亭', lat: 29.9, lng: 120.5 },
    { day: '第2天', period: '晚上', name: '安昌古镇', lat: 30.1, lng: 120.5 },
    { day: '第3天', period: '上午', name: '柯岩', lat: 30.0, lng: 120.45 },
    { day: '第3天', period: '下午', name: '书圣故里', lat: 30.0, lng: 120.58 },
    { day: '第3天', period: '晚上', name: '黄酒小镇', lat: 30.0, lng: 120.6 }
  ];
  const app = (await signIn(createApp({ config: {}, providerFactory: () => ({ completeJSON: async prompt => {
    prompts.push(prompt);
    if (!prompt.includes('人均花费')) return SPOTS;
    const names = [...prompt.matchAll(/【([^】]+)】（?/g)].map(match => match[1]).filter(name => name !== '绍兴');
    // 故意打乱顺序、给文本价格，第二块不返回 daily
    return {
      spots: names.reverse().map(name => ({ name, cost: name === '沈园' ? '40元' : name === '仓桥直街' ? '免费' : 50, costNote: '门票', tips: { summary: `${name}值得去`, highlights: ['a'], tips: [] } })),
      ...(prompt.includes('鲁迅故里') ? { daily: { hotel: 200, food: 100, transport: '30' } } : {})
    };
  } }) }), { model: MODEL }));
  const response = await app.fetch(new Request('http://local/api/plan', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dest: '绍兴', days: 3 })
  }));
  const { trip } = await response.json();
  assert.equal(response.status, 200);
  assert.equal(prompts.filter(prompt => prompt.includes('人均花费')).length, 2);
  const byName = Object.fromEntries(trip.spots.map(spot => [spot.name, spot]));
  assert.equal(byName['沈园'].cost, 40);
  assert.equal(byName['仓桥直街'].cost, 0);
  assert.equal(byName['黄酒小镇'].tips.summary, '黄酒小镇值得去');
  assert.deepEqual(trip.costBasis, { hotel: 200, food: 100, transport: 30 });
  // 7 站 × 50 + 40 + 0 = 390；住宿 2 晚 400；餐饮 300；交通 90
  assert.equal(trip.budget, '人均约 ¥1180');
});

test('a failed guide request keeps the plan and leaves budget pending', async () => {
  const SPOTS = ['上午', '下午', '晚上'].map((period, index) => ({ day: '第1天', period, name: `景点${index}`, lat: 30, lng: 120 + index / 100 }));
  const app = (await signIn(createApp({ config: {}, providerFactory: () => ({ completeJSON: async prompt => {
    if (prompt.includes('人均花费')) throw new Error('模型限流');
    return SPOTS;
  } }) }), { model: MODEL }));
  const response = await app.fetch(new Request('http://local/api/plan', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dest: '绍兴', days: 1 })
  }));
  const { trip } = await response.json();
  assert.equal(response.status, 200);
  assert.equal(trip.budget, '费用待核实');
  assert.deepEqual(trip.guideErrors, ['模型限流']);
  assert.equal(trip.spots[0].tips, null);
});
