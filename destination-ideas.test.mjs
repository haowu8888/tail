import assert from 'node:assert/strict';
import test from 'node:test';
import { signIn } from './test-session.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createApp } = require('./src/server/app.cjs');
const { normalizeIdeas, forecastWindow, buildIdeasPrompt } = require('./src/server/destination-ideas.cjs');

const IDEAS = {
  ideas: [
    { name: '大理', region: '云南', icon: '🏞️', summary: '苍山洱海晒太阳', reasons: ['冬天洱海有红嘴鸥', '晴天多'], days: 4, budget: 2800, transport: '飞机约 3 小时', bestFor: '情侣', caution: '早晚温差大', theme: '自然风光' },
    { name: '大理', region: '云南' },
    { name: '泉州', region: '福建', days: 9, budget: '-5', theme: '乱写' },
    { name: '', region: '空' }
  ]
};
const post = (path, body) => new Request(`http://local${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('ideas are trimmed, deduplicated and clamped', () => {
  const ideas = normalizeIdeas(IDEAS, []);
  assert.deepEqual(ideas.map(idea => idea.name), ['大理', '泉州']);
  assert.equal(ideas[1].days, 7);
  assert.equal(ideas[1].budget, null);
  assert.equal(ideas[1].theme, '');
  assert.equal(ideas[1].icon, '📍');
  assert.deepEqual(normalizeIdeas(IDEAS, ['大理']).map(idea => idea.name), ['泉州']);
});

test('forecast window only covers trips overlapping the next 4 days', () => {
  assert.deepEqual(forecastWindow('2026-12-02', 3, '2026-12-01'), { from: '2026-12-02', to: '2026-12-04' });
  assert.equal(forecastWindow('2026-12-05', 2, '2026-12-01'), null);
  assert.equal(forecastWindow('2026-11-20', 2, '2026-12-01'), null);
  assert.equal(forecastWindow('', 2, '2026-12-01'), null);
});

test('prompt carries season, scope, wish and excluded places', () => {
  const prompt = buildIdeasPrompt({ origin: '杭州', days: 2, scope: 'near', wish: '看海', exclude: ['舟山'], preferences: {}, today: '2026-12-01' });
  assert.match(prompt, /今天是 2026-12-01/);
  assert.match(prompt, /周边短途/);
  assert.match(prompt, /用户还说：看海/);
  assert.match(prompt, /不要再推荐：舟山/);
});

test('POST /api/ideas without Amap key returns model ideas only', async () => {
  const prompts = [];
  const app = await signIn(createApp({ provider: { completeJSON: async prompt => { prompts.push(prompt); return IDEAS; } } }));
  const response = await app.fetch(post('/api/ideas', { origin: '杭州', days: 3, scope: 'bogus', exclude: ['厦门'] }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.ideas.map(idea => idea.name), ['大理', '泉州']);
  assert.equal(body.ideas[0].km, undefined);
  assert.match(prompts[0], /范围：不限/);
  assert.match(prompts[0], /不要再推荐：厦门/);
  assert.equal((await app.fetch(post('/api/ideas', { days: 9 }))).status, 400);
});

test('POST /api/ideas adds Amap distance and forecast for dates in range', async () => {
  const urls = [];
  const places = { 杭州: '120.15,30.28', 云南大理: '100.23,25.59' };
  const app = await signIn(createApp({
    config: { amapIntervalMs: 0 },
    now: () => new Date(2026, 11, 1, 10),
    provider: { completeJSON: async () => IDEAS },
    fetchImpl: async url => {
      const target = new URL(url);
      urls.push(target.pathname);
      if (target.pathname === '/v3/geocode/geo') {
        const location = places[target.searchParams.get('address')];
        return Response.json(location ? { status: '1', geocodes: [{ location, adcode: '532901' }] } : { status: '1', geocodes: [] });
      }
      return Response.json({ status: '1', forecasts: [{ city: '大理市', casts: [
        { date: '2026-12-01', dayweather: '晴', nightweather: '晴', daytemp: '18', nighttemp: '3' },
        { date: '2026-12-02', dayweather: '多云', nightweather: '小雨', daytemp: '16', nighttemp: '4' }
      ] }] });
    }
  }), { amapKey: 'webservicekey' });
  const response = await app.fetch(post('/api/ideas', { origin: '杭州', days: 2, startDate: '2026-12-02' }));
  assert.equal(response.status, 200);
  const [dali, quanzhou] = (await response.json()).ideas;
  assert.equal(dali.km > 1800 && dali.km < 2200, true);
  assert.equal(dali.adcode, '532901');
  assert.deepEqual(dali.weather.map(cast => cast.date), ['2026-12-02']);
  assert.equal(quanzhou.km, undefined);
  assert.equal(urls.filter(path => path === '/v3/weather/weatherInfo').length, 1);
});
