import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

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

test('page settings select provider for test, generation and repair without leaking credentials', async () => {
  const selected = [];
  let calls = 0;
  const app = createApp({ config: {}, providerFactory: config => {
    selected.push(config);
    return { completeJSON: async prompt => {
      if (prompt.includes('ok')) return [{ ok: true }];
      if (String(prompt).includes('人均花费')) return { spots: [] };
      calls++;
      return calls === 1 ? SPOTS.slice(0, 1) : SPOTS.slice(1);
    } };
  } });
  assert.equal((await app.fetch(post('/api/test', { modelConfig: SETTINGS }))).status, 200);
  const result = await app.fetch(post('/api/plan', { dest: '北京', days: 1, modelConfig: SETTINGS }));
  assert.equal(result.status, 200);
  const text = await result.text();
  assert.equal(JSON.parse(text).trip.spots.length, 3);
  assert.equal(text.includes(SETTINGS.apiKey), false);
  assert.equal(text.includes('modelConfig'), false);
  assert.equal(selected.length, 4);
  for (const config of selected) assert.equal(config.apiKey, SETTINGS.apiKey);
});

test('model and credential changes isolate plan cache', async () => {
  let calls = 0;
  const app = createApp({ config: {}, providerFactory: () => ({ completeJSON: async prompt => { if (String(prompt).includes('人均花费')) return { spots: [] }; calls++; return SPOTS; } }) });
  const input = { dest: '北京', days: 1, modelConfig: SETTINGS };
  await app.fetch(post('/api/plan', input));
  const cached = await app.fetch(post('/api/plan', input));
  assert.equal((await cached.json()).cached, true);
  await app.fetch(post('/api/plan', { ...input, modelConfig: { ...SETTINGS, model: 'another-model' } }));
  await app.fetch(post('/api/plan', { ...input, modelConfig: { ...SETTINGS, apiKey: 'another-test-key' } }));
  assert.equal(calls, 3);
});

test('invalid settings fail before upstream and absent keys fail explicitly', async () => {
  assert.throws(() => validateModelSettings({ ...SETTINGS, apiUrl: 'file:///test' }), /HTTP/);
  assert.throws(() => validateModelSettings({ ...SETTINGS, apiKey: '' }), /API Key/);
  assert.throws(() => validateModelSettings({ ...SETTINGS, apiKey: 'key\nvalue' }), /换行/);
  const app = createApp({ config: {} });
  const response = await app.fetch(post('/api/test', {}));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error.message, /页面/);
});

test('saved browser settings restore endpoint, model and key across reloads', async () => {
  const stored = new Map();
  const setup = () => {
    const nodes = Object.fromEntries(['modelApiUrl', 'modelName', 'modelApiKey', 'saveModelSettings', 'testModelSettings', 'modelList', 'fetchModelList', 'modelSettingsStatus']
      .map(id => [id, { value: '', classList: { toggle() {} }, addEventListener(type, fn) { this[type] = fn; } }]));
    const status = [];
    const api = { configure(fn) { this.read = fn; }, test: async () => {} };
    const context = { window: {}, URL, document: { querySelector: selector => nodes[selector.slice(1)] },
      localStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) } };
    vm.runInNewContext(readFileSync('public/model-settings.js', 'utf8'), context);
    context.window.ModelSettings.init({ api, setStatus: (...args) => status.push(args) });
    return { nodes, api, status };
  };
  const first = setup();
  first.nodes.modelApiUrl.value = SETTINGS.apiUrl;
  first.nodes.modelName.value = SETTINGS.model;
  first.nodes.modelApiKey.value = SETTINGS.apiKey;
  first.nodes.saveModelSettings.click();
  assert.equal(first.api.read().apiKey, SETTINGS.apiKey);
  assert.deepEqual(JSON.parse(stored.get('xunjing_model_settings')), SETTINGS);
  const reloaded = setup();
  assert.equal(reloaded.nodes.modelApiKey.value, SETTINGS.apiKey);
  assert.deepEqual(JSON.parse(JSON.stringify(reloaded.api.read())), SETTINGS);
  reloaded.nodes.modelApiKey.value = 'updated-test-key';
  assert.equal(setup().nodes.modelApiKey.value, SETTINGS.apiKey);
  reloaded.nodes.saveModelSettings.click();
  assert.equal(setup().api.read().apiKey, 'updated-test-key');
  stored.set('xunjing_model_settings', JSON.stringify({ apiUrl: SETTINGS.apiUrl, model: SETTINGS.model }));
  const legacy = setup();
  assert.equal(legacy.nodes.modelName.value, SETTINGS.model);
  assert.equal(legacy.nodes.modelApiKey.value, '');
  assert.throws(() => legacy.api.read(), /API Key/);
});

test('amap key is saved beside model settings and sent as page source config', () => {
  const stored = new Map();
  const nodes = Object.fromEntries(['modelApiUrl', 'modelName', 'modelApiKey', 'amapKey', 'saveModelSettings', 'testModelSettings', 'modelList', 'fetchModelList', 'modelSettingsStatus']
    .map(id => [id, { value: '', classList: { toggle() {} }, addEventListener(type, fn) { this[type] = fn; } }]));
  const api = { configure(model, sources) { this.read = model; this.sources = sources; } };
  const init = () => {
    const context = { window: {}, URL, document: { querySelector: selector => nodes[selector.slice(1)] },
      localStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) } };
    vm.runInNewContext(readFileSync('public/model-settings.js', 'utf8'), context);
    context.window.ModelSettings.init({ api, setStatus() {} });
  };
  init();
  assert.equal(api.sources(), undefined);
  Object.assign(nodes.modelApiUrl, { value: SETTINGS.apiUrl });
  Object.assign(nodes.modelApiKey, { value: SETTINGS.apiKey });
  nodes.amapKey.value = ' amapkey123 ';
  nodes.saveModelSettings.click();
  nodes.amapKey.value = '';
  init();
  assert.equal(nodes.amapKey.value, 'amapkey123');
  assert.deepEqual(JSON.parse(JSON.stringify(api.sources())), { amapKey: 'amapkey123' });
});

test('server rejects malformed amap keys from the page', async () => {
  const app = createApp({ config: {} });
  const response = await app.fetch(post('/api/plan', { dest: '北京', days: 1, modelConfig: SETTINGS, sourceConfig: { amapKey: 'bad key!' } }));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error.message, /高德 Key/);
});
