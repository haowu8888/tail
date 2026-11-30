import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('./storage.js', import.meta.url), 'utf8');

function storageWith(getItem) {
  const context = { window: {}, localStorage: { getItem } };
  vm.runInNewContext(source, context);
  return context.window.TripStorage;
}

test('new history is empty while corrupted history fails explicitly', () => {
  assert.equal(storageWith(() => null).readHistory().length, 0);
  assert.throws(() => storageWith(() => '{broken').readHistory(), /JSON|property/i);
  assert.throws(() => storageWith(() => '{}').readHistory(), /历史记录格式无效/);
});

test('blocked local storage is not presented as empty history', () => {
  const failure = new Error('storage denied');
  assert.throws(() => storageWith(() => { throw failure; }).readHistory(), error => error === failure);
});
