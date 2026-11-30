import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('./trip-tools.js', import.meta.url), 'utf8');
const example = Object.freeze({
  id: '中文行程', title: '重庆 🌃 夜游', dest: '重庆', spots: [{ name: '洪崖洞', desc: '夜景与江风' }]
});

function createElement() {
  return {
    children: [], listeners: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(type, callback) { this.listeners[type] = callback; }
  };
}

function createTools(options = {}) {
  const list = createElement();
  const statuses = [];
  const clipboard = [];
  const loaded = [];
  const context = {
    window: {}, TextEncoder, TextDecoder, URL, URLSearchParams, Uint8Array, atob, btoa,
    location: { origin: 'http://localhost:4174', pathname: '/', search: '' },
    navigator: { clipboard: { writeText: async text => clipboard.push(text) } },
    document: { createElement, querySelector: () => list },
    prompt: () => '新的中文标题'
  };
  vm.runInNewContext(source, context);
  const tools = context.window.TripTools.create({
    getTrip: () => example,
    onLoad: trip => loaded.push(trip),
    setStatus: (...status) => statuses.push(status),
    storage: { readHistory: () => [example] },
    exporters: { toMarkdown: () => '# 行程' },
    ...options
  });
  return { tools, context, list, statuses, clipboard, loaded };
}

function historyButton(list, label) {
  const actions = list.children[0].children.find(child => child.className === 'spot-actions');
  return actions.children.find(button => button.textContent === label);
}

test('Chinese and emoji trip data round-trip through UTF-8 base64 share URLs', async () => {
  const { tools, context, clipboard, loaded } = createTools();
  await tools.shareTrip();
  const url = new URL(clipboard[0]);
  assert.equal(url.origin, context.location.origin);
  context.location.search = url.search;
  tools.loadSharedTrip();
  assert.deepEqual(JSON.parse(JSON.stringify(loaded[0])), example);
});

test('short share links store the trip on the server and load it back by id', async () => {
  const saved = new Map();
  const api = {
    share: async trip => { saved.set('abcdEFGH12', trip); return { id: 'abcdEFGH12' }; },
    loadShare: async id => ({ trip: saved.get(id) })
  };
  const { tools, context, clipboard, loaded } = createTools({ api });
  await tools.shareTrip();
  const url = new URL(clipboard[0]);
  assert.equal(url.search, '?s=abcdEFGH12');
  context.location.search = url.search;
  await tools.loadSharedTrip();
  assert.deepEqual(JSON.parse(JSON.stringify(loaded[0])), example);
});

test('shared links remain compatible with the existing encoded base64 format', () => {
  const { tools, context, loaded } = createTools();
  const base64 = Buffer.from(JSON.stringify(example), 'utf8').toString('base64');
  context.location.search = `?trip=${encodeURIComponent(base64)}`;
  tools.loadSharedTrip();
  assert.deepEqual(JSON.parse(JSON.stringify(loaded[0])), example);
});

test('renaming the active trip updates its title without losing unsaved trip fields', async () => {
  const renamed = [];
  const active = { ...example, budget: '自定义预算' };
  const { tools, list, loaded } = createTools({
    getTrip: () => active,
    storage: { readHistory: () => [example], renameTrip: (...args) => renamed.push(args) }
  });
  tools.renderHistory();
  await historyButton(list, '重命名').listeners.click();
  assert.deepEqual(renamed, [[example.id, '新的中文标题']]);
  assert.equal(loaded[0].title, '新的中文标题');
  assert.equal(loaded[0].budget, active.budget);
  assert.equal(active.title, example.title);
});

test('history load and rename failures produce visible error statuses', async () => {
  const { tools, list, statuses } = createTools({
    onLoad: () => { throw new Error('行程无效'); },
    storage: { readHistory: () => [example], renameTrip: () => { throw new Error('存储已满'); } }
  });
  tools.renderHistory();
  await historyButton(list, '载入').listeners.click();
  assert.deepEqual(statuses.at(-1), ['载入失败', '行程无效', true]);
  await historyButton(list, '重命名').listeners.click();
  assert.deepEqual(statuses.at(-1), ['重命名失败', '存储已满', true]);
});

test('invalid shared data and storage read failures are reported explicitly', () => {
  const { tools, context, statuses, list } = createTools({
    storage: { readHistory: () => { throw new Error('历史 JSON 破损'); } }
  });
  tools.renderHistory();
  assert.match(list.children[0].textContent, /历史 JSON 破损/);
  assert.deepEqual(statuses.at(-1), ['历史档案读取失败', '历史 JSON 破损', true]);
  context.location.search = '?trip=invalid-base64';
  tools.loadSharedTrip();
  assert.equal(statuses.at(-1)[0], '分享链接无效');
  assert.equal(statuses.at(-1)[2], true);
});

test('clipboard failures reject exports and sharing for the caller to display', async () => {
  const { tools, context, statuses } = createTools();
  context.navigator.clipboard.writeText = async () => { throw new Error('剪贴板权限被拒绝'); };
  await assert.rejects(tools.exportTrip('md'), /剪贴板权限被拒绝/);
  await assert.rejects(tools.shareTrip(), /剪贴板权限被拒绝/);
  assert.equal(statuses.length, 0);
});
