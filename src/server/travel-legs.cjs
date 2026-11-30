'use strict';

const Core = require('../../planner-core.js');
const { amapText } = require('./amap-client.cjs');

// 直线距离在这以内走路过去；“步行少一点”时更短
const WALK_KM = 1.5;
const SHORT_WALK_KM = 0.6;
// 每段路线最多保留的坐标点数，够画图又不让行程数据太大
const PATH_POINT_LIMIT = 60;
const MAX_PAIRS = 40;
// 公交超过这个时长时再查一次打车，给个对比
const SLOW_TRANSIT_MINUTES = 45;

// 用高德路径规划算相邻两站的真实交通方式、耗时和路线
function createLegPlanner({ amap }) {
    async function planLegs(pairs, options) {
        if (!options.amapKey) return {};
        const legs = await Promise.all(pairs.slice(0, MAX_PAIRS).map(async pair => {
            try {
                return await planLeg(pair, options);
            } catch (error) {
                options.signal?.throwIfAborted();
                return null;
            }
        }));
        return Object.fromEntries(legs.filter(Boolean).map(leg => [leg.key, leg]));
    }

    async function planLeg(pair, options) {
        const straight = Core.distanceKm(pair.from, pair.to);
        const transport = options.transport || '';
        const walkKm = transport === '步行少一点' ? SHORT_WALK_KM : WALK_KM;
        const base = { key: Core.legKey(pair.from, pair.to) };
        if (straight <= walkKm) return { ...base, ...(await walking(pair, options)) };
        if (transport === '公共交通优先') {
            const leg = await transit(pair, options);
            if (leg && leg.minutes > SLOW_TRANSIT_MINUTES) {
                const taxi = await driving(pair, options, 'taxi').catch(() => null);
                if (taxi) return { ...base, ...leg, taxi: { minutes: taxi.minutes, cost: taxi.cost } };
            }
            if (leg) return { ...base, ...leg };
        }
        return { ...base, ...(await driving(pair, options, transport === '自驾' ? 'drive' : 'taxi')) };
    }

    async function walking(pair, options) {
        const data = await amap.request('/v3/direction/walking', points(pair), options);
        const path = data.route?.paths?.[0];
        if (!path) throw new Error('没有步行路线');
        return { mode: 'walk', ...measure(path), path: simplify(stepLines(path.steps)) };
    }

    // 打车费 taxi_cost 只在 extensions=all 时返回
    async function driving(pair, options, mode) {
        const data = await amap.request('/v3/direction/driving', { ...points(pair), strategy: 0, extensions: 'all' }, options);
        const path = data.route?.paths?.[0];
        if (!path) throw new Error('没有驾车路线');
        const taxi = Number(amapText(data.route.taxi_cost));
        return { mode, ...measure(path), cost: mode === 'taxi' && taxi > 0 ? Math.round(taxi) : null, path: simplify(stepLines(path.steps)) };
    }

    async function transit(pair, options) {
        const data = await amap.request('/v3/direction/transit/integrated', { ...points(pair), city: options.city, strategy: 0, nightflag: 0 }, options);
        const plan = data.route?.transits?.[0];
        if (!plan) return null;
        const segments = Array.isArray(plan.segments) ? plan.segments : [];
        const lines = segments.flatMap(segment => buslines(segment).slice(0, 1));
        // 全程步行的“公交方案”直接按步行算
        if (!lines.length) return { mode: 'walk', ...measure(plan), path: simplify(segments.flatMap(segment => stepLines(segment.walking?.steps))) };
        const cost = Number(amapText(plan.cost));
        return {
            mode: 'transit',
            ...measure(plan),
            cost: cost > 0 ? Math.round(cost) : null,
            summary: lines.map(line => shortLineName(line.name)).filter(Boolean).join(' → '),
            path: simplify(segments.flatMap(segment => [...stepLines(segment.walking?.steps), ...buslines(segment).slice(0, 1).flatMap(line => parseLine(line.polyline))]))
        };
    }

    return { planLegs };
}

function points(pair) {
    return { origin: lngLat(pair.from), destination: lngLat(pair.to) };
}

function lngLat(spot) {
    return `${Number(spot.lng).toFixed(6)},${Number(spot.lat).toFixed(6)}`;
}

function measure(path) {
    const meters = Number(amapText(path.distance));
    const seconds = Number(amapText(path.duration));
    return {
        km: Number.isFinite(meters) ? Math.round(meters / 100) / 10 : null,
        minutes: Number.isFinite(seconds) ? Math.max(1, Math.round(seconds / 60)) : null
    };
}

function buslines(segment) {
    const lines = segment?.bus?.buslines;
    return Array.isArray(lines) ? lines : [];
}

// "地铁2号线(朝阳门--西直门)" → "地铁2号线"
function shortLineName(name) {
    return amapText(name).replace(/\(.*$/, '').trim();
}

function stepLines(steps) {
    return (Array.isArray(steps) ? steps : []).flatMap(step => parseLine(step?.polyline));
}

// 高德 polyline："经度,纬度;经度,纬度"，转成 [纬度, 经度]
function parseLine(value) {
    return amapText(value).split(';').map(point => point.split(',').map(Number))
        .filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat))
        .map(([lng, lat]) => [lat, lng]);
}

function simplify(path) {
    if (path.length <= PATH_POINT_LIMIT) return path.map(roundPoint);
    const step = (path.length - 1) / (PATH_POINT_LIMIT - 1);
    return Array.from({ length: PATH_POINT_LIMIT }, (_, index) => roundPoint(path[Math.round(index * step)]));
}

function roundPoint([lat, lng]) {
    return [Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5];
}

module.exports = { createLegPlanner };
