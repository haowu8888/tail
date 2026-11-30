import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';

const require = createRequire(import.meta.url);
const core = require('../planner-core.js');
const context = { window: {} };
vm.runInNewContext(readFileSync(new URL('./trip-model.js', import.meta.url), 'utf8'), context);
const model = context.window.TripModel.create(core);

function sampleTrip() {
  return {
    id: 'test-trip', dest: '北京', title: '北京路线', days: 1,
    spots: [
      { day: '第1天', period: '上午', name: '北京站', lat: 39.9, lng: 116.4, sources: [{ id: 'amap', status: 'ok' }] },
      { day: '第1天', period: '下午', name: '天津站', lat: 39.1, lng: 117.2 },
      { day: '第1天', period: '晚上', name: '上海站', lat: 31.2, lng: 121.4 }
    ]
  };
}

test('deleting a stop recalculates route, warnings and missing periods without mutating the trip', () => {
  const original = sampleTrip();
  const previous = model.update(original);
  const snapshot = JSON.stringify(previous);
  const edited = model.update(previous, previous.spots.slice(0, 2));
  assert.ok(edited.route.totalKm < previous.route.totalKm);
  assert.equal(edited.route.legs.length, 1);
  assert.equal(edited.quality.longJumps.length, 0);
  assert.equal(edited.completeness.isComplete, false);
  assert.equal(edited.completeness.missingSlots[0].period, '晚上');
  assert.match(edited.overview, /仍有缺失时段/);
  assert.equal(edited.spots[0].sources[0].status, 'ok');
  assert.equal(JSON.stringify(previous), snapshot);
});

test('replacing coordinates updates distance while retaining sources of untouched stops', () => {
  const original = model.update(sampleTrip());
  const replacement = { ...original.spots[2], name: '故宫', lat: 39.92, lng: 116.4 };
  const updated = model.update(original, [...original.spots.slice(0, 2), replacement]);
  assert.notEqual(updated.route.totalKm, original.route.totalKm);
  assert.equal(updated.spots[0].sources[0].id, 'amap');
  assert.equal(updated.completeness.isComplete, true);
});

test('removing every stop keeps the planned days and reports missing periods', () => {
  const updated = model.update(sampleTrip(), []);
  assert.equal(updated.days, 1);
  assert.equal(updated.route.totalKm, 0);
  assert.equal(updated.completeness.missingSlots.length, 3);
});

test('legacy history derives its planned days before editing', () => {
  const { days, ...legacy } = sampleTrip();
  const migrated = model.update(legacy);
  assert.equal(migrated.days, days);
  assert.equal(model.update(migrated, []).days, days);
});

test('invalid shared trip data is rejected before persistence', () => {
  assert.throws(() => model.update(null), /缺少目的地/);
  assert.throws(() => model.update({ ...sampleTrip(), days: -1 }), /天数无效/);
  assert.throws(() => model.update(sampleTrip(), [{ day: '第1天', period: '上午', name: '无效站', lat: 91, lng: 1 }]), /坐标/);
});

test('replacement selects the requested stop instead of blindly taking the first model result', () => {
  const original = model.update(sampleTrip());
  const updated = model.replace(original, {
    mode: 'edit', index: 1, name: '故宫', candidates: [
      { name: '天坛', lat: 39.88, lng: 116.41 },
      { name: '故宫', lat: 39.92, lng: 116.4, sources: [{ id: 'amap', status: 'ok' }] }
    ]
  });
  assert.equal(updated.spots[1].name, '故宫');
  assert.equal(updated.spots[1].period, '下午');
  assert.equal(updated.spots[1].time, original.spots[1].time);
  assert.equal(updated.spots[1].sources[0].id, 'amap');
  assert.equal(original.spots[1].name, '天津站');
});

test('a model response without the requested stop fails and leaves the original unchanged', () => {
  const original = model.update(sampleTrip());
  const snapshot = JSON.stringify(original);
  assert.throws(() => model.replace(original, {
    mode: 'edit', index: 1, name: '故宫', candidates: [{ name: '天坛', lat: 39.88, lng: 116.41 }]
  }), /未返回指定景点/);
  assert.equal(JSON.stringify(original), snapshot);
});
