import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { createRequire } from 'node:module';

const source = fs.readFileSync(new URL('./planner-core.js', import.meta.url), 'utf8');
const context = { window: {}, URL };
vm.runInNewContext(source, context);
const core = context.window.PlannerCore;

const fenced = '```json\n[{"day":"第1天","period":"上午","name":"解放碑","lat":29.563,"lng":106.577}]\n```';
assert.equal(core.forceExtractJSON(fenced)[0].name, '解放碑');

const partial = [
  { day: '第1天', period: '上午', name: '解放碑', lat: 29.563, lng: 106.577 },
  { day: '第1天', period: '晚上', name: '洪崖洞', lat: 29.562, lng: 106.585 },
  { day: '第2天', period: '上午', name: '磁器口', lat: 29.581, lng: 106.45 }
];
const report = core.validateItinerary(partial, 2);
assert.equal(report.isComplete, false);
assert.equal(JSON.stringify(report.missingSlots.map(slot => `${slot.day}-${slot.period}`)), JSON.stringify([
  '第1天-下午',
  '第2天-下午',
  '第2天-晚上'
]));

const normalized = core.normalizeItinerary([{ day: '第1天', period: '上午', name: '鹅岭二厂', lat: '29.56', lng: '106.54', alts: '李子坝' }]);
assert.equal(normalized[0].lat, 29.56);
assert.equal(JSON.stringify(normalized[0].alts), '[]');

const prompt = core.buildRepairPrompt({
  dest: '重庆',
  days: 2,
  preferences: { pace: '轻松', budget: '均衡', theme: '美食夜景', transport: '地铁优先' },
  existingSpots: partial,
  missingSlots: report.missingSlots
});
assert.match(prompt, /第1天下午/);
assert.match(prompt, /第2天晚上/);
assert.match(prompt, /不要重复/);

const sorted = core.sortItinerary([
  { day: '第2天', period: '晚上', name: 'B', lat: 1, lng: 1 },
  { day: '第1天', period: '下午', name: 'A', lat: 1, lng: 1 },
  { day: '第1天', period: '上午', name: 'C', lat: 1, lng: 1 }
]);
assert.equal(sorted.map(spot => `${spot.day}-${spot.period}-${spot.name}`).join('|'), '第1天-上午-C|第1天-下午-A|第2天-晚上-B');

const quality = core.auditItineraryQuality([
  { day: '第1天', period: '上午', name: 'A', lat: 91, lng: 1 },
  { day: '第1天', period: '下午', name: 'A', lat: 20, lng: 20 },
  { day: '第1天', period: '晚上', name: 'B', lat: 21, lng: 21 }
]);
assert.equal(quality.isReliable, false);
assert.equal(quality.invalidCoordinates.length, 1);
assert.equal(quality.duplicateNames.length, 1);
assert.equal(quality.longJumps.length > 0, true);

const makeSpot = (name, coordinates = {}) => ({
  day: '第1天', period: '上午', time: '09:00', name, lat: 30, lng: 120, ...coordinates
});
const plain = value => JSON.parse(JSON.stringify(value));

test('normalization and sorting preserve sources without mutating input', () => {
  const source = Object.freeze({ id: 'amap', status: 'ok', rating: '4.7', href: 'https://www.amap.com/' });
  const spot = Object.freeze({
    ...makeSpot('来源景点'), alts: Object.freeze(['备选']), sources: Object.freeze([source])
  });
  const spots = Object.freeze([spot]);
  const original = JSON.stringify(spots);
  const normalized = core.normalizeItinerary(spots);
  const sorted = core.sortItinerary(spots);

  for (const result of [normalized, sorted]) {
    assert.deepEqual(plain(result[0].sources), [source]);
    assert.notEqual(result[0].sources, spot.sources);
    assert.notEqual(result[0].sources[0], source);
    assert.notEqual(result[0].alts, spot.alts);
    result[0].sources[0].rating = '5';
  }
  assert.equal(JSON.stringify(spots), original);
});

test('coordinate validation accepts zero and boundaries while rejecting non-finite values', () => {
  const valid = [{ lat: 0, lng: 0 }, { lat: 90, lng: 180 }, { lat: -90, lng: -180 }];
  const invalid = [
    { lat: 91, lng: 0 }, { lat: 0, lng: 181 }, { lat: NaN, lng: 1 },
    { lat: Infinity, lng: 1 }, { lat: 1, lng: -Infinity }, { lat: null, lng: 1 },
    { lat: false, lng: 1 }, { lat: '', lng: 1 }, { lng: 1 }
  ];
  valid.forEach(spot => assert.equal(core.isValidCoordinate(spot), true));
  invalid.forEach(spot => assert.equal(core.isValidCoordinate(spot), false));
  const normalized = core.normalizeItinerary([makeSpot('字符串坐标', { lat: '0', lng: '12.3' })]);
  assert.equal(core.isValidCoordinate(normalized[0]), true);
  assert.equal(normalized[0].lat, 0);
  invalid.forEach(coordinates => {
    const spot = core.normalizeItinerary([makeSpot('无效坐标', { lat: undefined, ...coordinates })])[0];
    assert.equal(core.isValidCoordinate(spot), false);
  });
});

test('zero coordinates and additional stops still satisfy coverage-based completeness', () => {
  const spots = [
    makeSpot('晨间一站', { lat: 0, lng: 0 }),
    makeSpot('晨间加站', { lat: 0, lng: 1 }),
    makeSpot('下午一站', { period: '下午', lat: 1, lng: 0 }),
    makeSpot('夜间一站', { period: '晚上', lat: 1, lng: 1 })
  ];
  const report = core.validateItinerary(spots, 1);
  assert.equal(report.isComplete, true);
  assert.equal(report.actualCount, spots.length);
  assert.equal(report.expectedCount, 3);
  assert.equal(report.missingSlots.length, 0);
  assert.equal(core.auditItineraryQuality(spots).invalidCoordinates.length, 0);
});

test('invalid coordinates cannot occupy a required itinerary slot', () => {
  const spots = [
    makeSpot('无效上午', { lat: Infinity }),
    makeSpot('下午', { period: '下午' }),
    makeSpot('晚上', { period: '晚上' })
  ];
  const report = core.validateItinerary(spots, 1);
  assert.equal(report.isComplete, false);
  assert.deepEqual(plain(report.missingSlots), [{ day: '第1天', period: '上午' }]);
  assert.equal(core.auditItineraryQuality(spots).invalidCoordinates.length, 1);
});

test('empty, single-stop and coincident routes have explicit zero-distance summaries', () => {
  for (const spots of [[], [makeSpot('唯一一站')], [makeSpot('A'), makeSpot('B')]]) {
    const route = core.buildRouteSummary(spots);
    assert.equal(route.mode, 'estimated');
    assert.equal(route.provider, 'local-haversine');
    assert.equal(route.totalKm, 0);
    assert.equal(route.legs.length, Math.max(0, spots.length - 1));
  }
});

test('route summaries retain supplied order and known geographic distances', () => {
  const spots = Object.freeze([
    Object.freeze(makeSpot('A', { day: '第2天', lat: 0, lng: 0 })),
    Object.freeze(makeSpot('B', { lat: 0, lng: 1 })),
    Object.freeze(makeSpot('C', { lat: 1, lng: 1 }))
  ]);
  const route = core.buildRouteSummary(spots);
  assert.deepEqual(plain(route.legs), [
    { from: 'A', to: 'B', km: 111.2, mode: 'estimated' },
    { from: 'B', to: 'C', km: 111.2, mode: 'estimated' }
  ]);
  assert.equal(route.totalKm, 222.4);
});

test('route summaries explicitly reject invalid coordinates', () => {
  const invalid = [{ lat: NaN }, { lng: Infinity }, { lat: 91 }, { lng: null }];
  invalid.forEach(coordinates => {
    assert.throws(() => core.buildRouteSummary([makeSpot('无效景点', coordinates)]), /坐标无效/);
  });
});

test('server route summaries use the shared core implementation', () => {
  const require = createRequire(import.meta.url);
  const server = require('./src/server/route-summary.cjs');
  const shared = require('./planner-core.js');
  assert.equal(server.buildRouteSummary, shared.buildRouteSummary);
});

test('budget estimate falls back to amap cost and counts nights as days minus one', () => {
  const spots = [
    { day: '第1天', period: '上午', name: 'A', lat: 30, lng: 120, cost: 80 },
    { day: '第1天', period: '下午', name: 'B', lat: 30, lng: 120, sources: [{ id: 'amap', detail: { cost: '65' } }] },
    { day: '第2天', period: '上午', name: 'C', lat: 30, lng: 120 }
  ];
  const budget = core.estimateBudget({ days: 2, spots, costBasis: { hotel: 150, food: 90, transport: 20 } });
  assert.equal(budget.tickets, 145);
  assert.equal(budget.hotel, 150);
  assert.equal(budget.food, 180);
  assert.equal(budget.transport, 40);
  assert.equal(budget.total, 515);
  assert.deepEqual(Array.from(budget.unpriced), ['C']);
  assert.equal(core.estimateBudget({ days: 1, spots: [spots[2]] }), null);
  assert.equal(core.normalizeSpotCost('免费'), 0);
  assert.equal(core.normalizeSpotCost('约1,200元'), 1200);
  assert.equal(core.normalizeSpotCost('看情况'), null);
});
