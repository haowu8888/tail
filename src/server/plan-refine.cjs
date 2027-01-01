'use strict';

const Core = require('../../planner-core.js');
const { buildRouteSummary } = require('./route-summary.cjs');
const { httpError } = require('./http-errors.cjs');

const REFINE_TEMPERATURE = 0.3;

// AI 对话式局部微调：保留未改动景点的已有高德信息、游玩参考和打卡记录，只为新增/替换景点补全信息
function createPlanRefiner({ provider, sourceEnricher, legPlanner, tripGuide }) {
    return async function refineTrip({ trip, instruction, modelConfig, sourceConfig }, options = {}) {
        const { signal } = options;
        signal?.throwIfAborted();
        const existingSpots = Core.sortItinerary(trip.spots || []);
        const raw = await provider.completeJSON(
            buildRefinePrompt({ trip, existingSpots, instruction }),
            REFINE_TEMPERATURE,
            { signal, modelConfig }
        );
        signal?.throwIfAborted();
        const nextSpots = Core.sortItinerary(normalizeRefineResult(raw));
        if (!nextSpots.length) {
            throw httpError({ status: 502, code: 'REFINE_FAILED', message: 'AI 没有返回调整后的行程景点' });
        }
        const quality = Core.auditItineraryQuality(nextSpots, trip.origin);
        if (quality.invalidCoordinates.length) {
            throw httpError({ status: 502, code: 'QUALITY_FAILED', message: 'AI 调整后的景点坐标无效', details: quality });
        }

        const existingByName = new Map(existingSpots.map(spot => [spot.name.trim(), spot]));
        const mergedSpots = nextSpots.map(spot => {
            const prev = existingByName.get(spot.name.trim());
            if (!prev) return { ...spot, _isNew: true };
            return {
                ...prev,
                day: spot.day,
                period: spot.period,
                time: spot.time || prev.time,
                desc: spot.desc || prev.desc,
                alts: spot.alts?.length ? spot.alts : prev.alts
            };
        });

        const amapKey = sourceConfig?.amapKey;
        const newIndices = mergedSpots.map((spot, idx) => (spot._isNew ? idx : -1)).filter(idx => idx !== -1);
        const newSpotsOnly = newIndices.map(idx => {
            const { _isNew, ...clean } = mergedSpots[idx];
            return clean;
        });

        // 只对新增/替换的景点查高德与游玩参考，大幅节省耗时和额度
        const [enrichedNew, guide] = await Promise.all([
            newSpotsOnly.length
                ? sourceEnricher.enrichTrip({ ...trip, spots: newSpotsOnly }, { signal, amapKey }).then(res => res.spots)
                : [],
            newSpotsOnly.length && tripGuide
                ? tripGuide({ ...trip, days: 1, spots: newSpotsOnly }, { signal, modelConfig, preferences: trip.preferences })
                : null
        ]);

        const finalSpots = mergedSpots.map(spot => {
            const { _isNew, ...clean } = spot;
            return clean;
        });
        newIndices.forEach((spotIndex, pos) => {
            const enriched = enrichedNew[pos] || finalSpots[spotIndex];
            const tipPatch = guide?.spots?.[pos] || {};
            finalSpots[spotIndex] = { ...enriched, ...tipPatch };
        });

        const origin = Core.normalizeOrigin(trip.origin);
        const allPairs = Core.travelPairs(finalSpots, origin);
        const retainedLegs = {};
        const missingPairs = [];
        for (const pair of allPairs) {
            if (trip.legs?.[pair.key]) retainedLegs[pair.key] = trip.legs[pair.key];
            else missingPairs.push(pair);
        }
        const computedLegs = legPlanner && amapKey && missingPairs.length
            ? await legPlanner.planLegs(missingPairs, { signal, amapKey, transport: trip.preferences?.transport, city: trip.dest })
            : {};

        const days = Math.max(
            Number(trip.days) || 1,
            ...finalSpots.map(spot => Number(String(spot.day).match(/\d+/)?.[0] || 1))
        );
        const nextTrip = {
            ...trip,
            days,
            spots: finalSpots,
            legs: { ...retainedLegs, ...computedLegs },
            route: buildRouteSummary(finalSpots),
            quality: Core.auditItineraryQuality(finalSpots, origin)
        };
        const budget = Core.estimateBudget(nextTrip);
        return {
            trip: budget ? { ...nextTrip, budget: `人均约 ¥${budget.total}` } : nextTrip,
            changedCount: newIndices.length
        };
    };
}

function buildRefinePrompt({ trip, existingSpots, instruction }) {
    const lines = existingSpots.map((spot, i) => `${i + 1}. ${spot.day} ${spot.period} ${spot.time || ''}【${spot.name}】(${spot.tag || '景点'}) - ${spot.desc || ''}`);
    const origin = Core.normalizeOrigin(trip.origin);
    return [
        `你正在帮用户微调【${trip.dest}】的 ${trip.days} 天旅行行程。`,
        origin ? `起点：${origin.name}，尽量控制在周边 ${origin.radiusKm || 15} 公里内。` : '',
        trip.preferences?.hotel ? `用户已订住宿：${trip.preferences.hotel}。` : '',
        '当前行程：',
        ...lines,
        '',
        `用户的修改要求：${instruction}`,
        '规则：',
        '- 只改动与修改要求相关的天数或景点；不需要改动的景点请原样保留（name、day、period、time、lat、lng 不要随意改名）。',
        '- 修改后的完整行程仍然需要覆盖合理时段，不要重复景点，坐标必须真实且顺路。',
        '- 每个景点保留 1~3 个同类备选景点放在 alts。',
        '只能输出修改后的完整行程严格 JSON 数组，不要 Markdown，不要解释。',
        '单项格式：{"day":"第1天","period":"上午","time":"09:00","name":"景点全称","lat":纬度数字,"lng":经度数字,"tag":"分类","icon":"📍","desc":"20字以内亮点","alts":["备选A","备选B"]}'
    ].filter(Boolean).join('\n');
}

function normalizeRefineResult(raw) {
    if (Array.isArray(raw)) return Core.normalizeItinerary(raw);
    if (raw && typeof raw === 'object' && Array.isArray(raw.spots)) return Core.normalizeItinerary(raw.spots);
    throw httpError({ status: 502, code: 'REFINE_FAILED', message: 'AI 返回的微调结果格式无效' });
}

module.exports = { createPlanRefiner, buildRefinePrompt };
