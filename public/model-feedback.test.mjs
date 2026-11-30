import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

function setup(models) {
  const nodes = Object.fromEntries(['modelApiUrl', 'modelName', 'modelApiKey', 'saveModelSettings',
    'testModelSettings', 'modelList', 'fetchModelList', 'modelSettingsStatus', 'modelListField'].map(id => [id, {
    value: '', textContent: '', disabled: false, classes: new Set(),
    addEventListener(type, fn) { this[type] = fn; }, replaceChildren(...items) { this.items = items; }
  }]));
  for (const node of Object.values(nodes)) node.classList = {
    add: value => node.classes.add(value), remove: value => node.classes.delete(value),
    toggle: (value, enabled) => enabled ? node.classes.add(value) : node.classes.delete(value)
  };
  const context = { window: {}, URL, Option: function (text, value) { this.text = text; this.value = value; },
    document: { querySelector: selector => nodes[selector.slice(1)] },
    localStorage: { getItem: () => null } };
  vm.runInNewContext(readFileSync(new URL('./model-settings.js', import.meta.url), 'utf8'), context);
  context.window.ModelSettings.init({ api: { configure() {}, models }, setStatus() {} });
  return nodes;
}

test('fetch click immediately shows missing credentials beside the button and restores button', async () => {
  const nodes = setup(async () => { throw new Error('must not call upstream'); });
  await nodes.fetchModelList.click({ currentTarget: nodes.fetchModelList });
  assert.match(nodes.modelSettingsStatus.textContent, /获取模型失败.*API Key/);
  assert.equal(nodes.modelSettingsStatus.classes.has('error'), true);
  assert.equal(nodes.fetchModelList.textContent, '获取模型');
  assert.equal(nodes.fetchModelList.disabled, false);
});

test('fetch click shows loading then local success and selectable models', async () => {
  const completion = Promise.withResolvers();
  const nodes = setup(() => completion.promise);
  nodes.modelApiKey.value = 'test-key';
  const pending = nodes.fetchModelList.click({ currentTarget: nodes.fetchModelList });
  assert.equal(nodes.fetchModelList.textContent, '获取中…');
  assert.equal(nodes.fetchModelList.disabled, true);
  assert.match(nodes.modelSettingsStatus.textContent, /正在获取模型/);
  completion.resolve({ models: ['model-a'] });
  await pending;
  assert.match(nodes.modelSettingsStatus.textContent, /共 1 个模型/);
  assert.equal(nodes.modelList.items[1].value, 'model-a');
  nodes.modelList.value = 'model-a';
  nodes.modelList.change();
  assert.equal(nodes.modelName.value, 'model-a');
});
