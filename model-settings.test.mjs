import assert from 'node:assert/strict';
import test from 'node:test';
import { signIn, jsonRequest } from './test-session.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createApp } = require('./src/server/app.cjs');
const { validateModelSettings } = require('./src/server/model-settings.cjs');
const SETTINGS = { apiUrl: 'https://example.test/v1/chat/completions', model: 'test-model', apiKey: 'test-only-key' };
const SPOTS = ['上午', '下午', '晚上'].map((period, index) => ({
  day: '第1天', period, name: String(index), lat: 30, lng: 104
}));
const post = (path, body) => new Request('http://local' + path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
});

test('admin model settings drive test, generation and repair without leaking credentials', async () => {
  const selected = [];
  let calls = 0;
  const app = await signIn(createApp({ config: {}, providerFactory: config => {
    selected.push(config);
    return { completeJSON: async prompt => {
      if (prompt.includes('ok')) return [{ ok: true }];
      if (String(prompt).includes('人均花费')) return { spots: [] };
      calls++;
      return calls === 1 ? SPOTS.slice(0, 1) : SPOTS.slice(1);
    } };
  } }), { model: SETTINGS });
  const described = await (await app.fetch(new Request('http://local/api/admin/settings'))).json();
  assert.deepEqual(described.model, { apiUrl: SETTINGS.apiUrl, model: SETTINGS.model, keyTail: '-key' });
  assert.equal(JSON.stringify(described).includes(SETTINGS.apiKey), false);
  // 测试连接不填 Key 时用已保存的
  assert.equal((await app.fetch(post('/api/admin/settings/test', { apiUrl: SETTINGS.apiUrl, model: SETTINGS.model }))).status, 200);
  const result = await app.fetch(post('/api/plan', { dest: '北京', days: 1, modelConfig: { ...SETTINGS, apiKey: 'forged' } }));
  assert.equal(result.status, 200);
  const text = await result.text();
  assert.equal(JSON.parse(text).trip.spots.length, 3);
  assert.equal(text.includes(SETTINGS.apiKey), false);
  assert.equal(text.includes('modelConfig'), false);
  assert.equal(selected.length, 4);
  for (const config of selected) assert.equal(config.apiKey, SETTINGS.apiKey);
});

test('changing the admin model isolates plan cache', async () => {
  let calls = 0;
  const app = await signIn(createApp({ config: {}, providerFactory: () => ({ completeJSON: async prompt => { if (String(prompt).includes('人均花费')) return { spots: [] }; calls++; return SPOTS; } }) }), { model: SETTINGS, pricing: { welcome: 10, plan: 0, ideas: 0, spot: 0, tips: 0 } });
  const input = { dest: '北京', days: 1 };
  await app.fetch(post('/api/plan', input));
  const cached = await app.fetch(post('/api/plan', input));
  assert.equal((await cached.json()).cached, true);
  await app.fetch(jsonRequest('/api/admin/settings/model', { ...SETTINGS, model: 'another-model', apiKey: '' }, 'PUT'));
  await app.fetch(post('/api/plan', input));
  await app.fetch(jsonRequest('/api/admin/settings/model', { ...SETTINGS, model: 'another-model', apiKey: 'another-test-key' }, 'PUT'));
  await app.fetch(post('/api/plan', input));
  assert.equal(calls, 3);
});

test('invalid settings fail before upstream and missing model fails explicitly', async () => {
  assert.throws(() => validateModelSettings({ ...SETTINGS, apiUrl: 'file:///test' }), /HTTP/);
  assert.throws(() => validateModelSettings({ ...SETTINGS, apiKey: '' }), /API Key/);
  assert.throws(() => validateModelSettings({ ...SETTINGS, apiKey: 'key\nvalue' }), /换行/);
  const app = await signIn(createApp({ config: {} }));
  const saved = await app.fetch(jsonRequest('/api/admin/settings/model', { ...SETTINGS, apiUrl: 'file:///etc' }, 'PUT'));
  assert.equal(saved.status, 400);
  const response = await app.fetch(post('/api/plan', { dest: '北京', days: 1 }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error.message, /后台配置模型/);
  // 没配模型导致失败的积分要退回
  const me = await (await app.fetch(new Request('http://local/api/auth/me'))).json();
  assert.equal(me.user.points, 10);
});

test('server rejects malformed amap keys in the admin page', async () => {
  const app = await signIn(createApp({ config: {} }));
  const response = await app.fetch(jsonRequest('/api/admin/settings/amap', { amapKey: 'bad key!' }, 'PUT'));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error.message, /高德 Key/);
  const cleared = await app.fetch(jsonRequest('/api/admin/settings/amap', { clear: true }, 'PUT'));
  assert.equal((await cleared.json()).amap, null);
});
