'use strict';

const Core = require('../../planner-core.js');
const { createHash } = require('node:crypto');
const { buildRouteSummary } = require('./route-summary.cjs');
const { httpError } = require('./http-errors.cjs');
const { weatherLines } = require('./weather.cjs');

const DEFAULT_CACHE_TTL_MS = 600_000;
const PLAN_TEMPERATURE = 0.25;
const REPAIR_TEMPERATURE = 0.2;

function createPlanService({ config, provider, sourceEnricher, tripGuide, legPlanner, weather }) {
    const cache = new Map();
    return async function buildTrip(input, options = {}) {
        const { onProgress = () => {}, signal } = options;
        signal?.throwIfAborted();
        const key = createHash('sha256').update(JSON.stringify(input)).digest('hex');
        for (const [entryKey, entry] of cache) {
            if (entry.expiresAt <= Date.now()) cache.delete(entryKey);
        }
        const cached = cache.get(key);
        if (cached && cached.expiresAt >= Date.now()) return { ...cached.trip, cached: true };
        cache.delete(key);
        const amapKey = input.sourceConfig?.amapKey;
        const forecast = await lookupWeather({ input, weather, amapKey, onProgress, signal });
        const report = await generateReport({ input: { ...input, weather: weatherLines(forecast, input.startDate, input.days) }, provider, onProgress, signal });
        const quality = validateQuality(report.validSpots);
        signal?.throwIfAborted();
        const trip = buildTripData({ input, report, quality, adcode: forecast?.adcode });
        // 行程先给前端显示，参考、费用和路线随后补上
        onProgress({ step: 'draft', message: `${amapKey ? '查询高德景点和路线，' : ''}整理游玩参考、费用和住宿（${trip.spots.length} 个景点）`, trip });
        // 高德查询（之后算路线）和游玩参考/费用整理互不依赖，同时进行
        const [sourcedTrip, guide] = await Promise.all([
            sourceEnricher.enrichTrip(trip, { signal, amapKey }).then(async enriched => {
                if (!legPlanner || !amapKey) return enriched;
                const legs = await legPlanner.planLegs(Core.travelPairs(enriched.spots), { signal, amapKey, transport: input.preferences.transport, city: input.dest });
                return { ...enriched, legs };
            }),
            tripGuide ? tripGuide(trip, { signal, modelConfig: input.modelConfig, preferences: input.preferences }) : null
        ]);
        signal?.throwIfAborted();
        const enrichedTrip = applyGuide(sourcedTrip, guide);
        const ttlMs = Number(config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
        if (ttlMs > 0) cache.set(key, { trip: enrichedTrip, expiresAt: Date.now() + ttlMs });
        onProgress({ step: 'map', message: '绘制路线摘要', route: enrichedTrip.route });
        return enrichedTrip;
    };
}

// 填了出发日期和高德 Key 时先查天气，让模型把下雨的日子排成室内；查不到不影响规划
async function lookupWeather({ input, weather, amapKey, onProgress, signal }) {
    if (!weather || !amapKey || !input.startDate) return null;
    onProgress({ step: 'plan', message: '查询目的地天气预报' });
    try {
        return await weather.lookup({ dest: input.dest, amapKey, signal });
    } catch (error) {
        signal?.throwIfAborted();
        return null;
    }
}

async function generateReport({ input, provider, onProgress, signal }) {
    const firstPlan = await provider.completeJSON(Core.buildFullPlanPrompt(input), PLAN_TEMPERATURE, { signal, modelConfig: input.modelConfig });
    signal?.throwIfAborted();
    const spots = Core.sortItinerary(firstPlan);
    const report = Core.validateItinerary(spots, input.days);
    onProgress({ step: 'validate', message: '校验缺失时段', missingSlots: report.missingSlots });
    if (report.isComplete) return report;
    onProgress({ step: 'repair', message: '补全缺失景点', missingSlots: report.missingSlots });
    const repairPlan = await provider.completeJSON(
        Core.buildRepairPrompt({ ...input, existingSpots: spots, missingSlots: report.missingSlots }),
        REPAIR_TEMPERATURE,
        { signal, modelConfig: input.modelConfig }
    );
    signal?.throwIfAborted();
    const repairSpots = normalizeRepairPlan(repairPlan);
    const repaired = Core.validateItinerary(Core.sortItinerary(spots.concat(repairSpots)), input.days);
    if (!repaired.isComplete) {
        throw httpError({
            status: 502,
            code: 'INCOMPLETE_PLAN',
            message: 'AI 返回的行程仍不完整，已拒绝保存伪成功。',
            details: { missingSlots: repaired.missingSlots }
        });
    }
    return repaired;
}

function applyGuide(trip, guide) {
    if (!guide) return trip;
    const spots = trip.spots.map((spot, index) => ({ ...spot, ...guide.spots[index] }));
    const next = { ...trip, spots, costBasis: guide.costBasis, stays: guide.stays || [] };
    if (guide.errors.length) next.guideErrors = guide.errors;
    const budget = Core.estimateBudget(next);
    return budget ? { ...next, budget: `人均约 ¥${budget.total}` } : next;
}

function normalizeRepairPlan(value) {
    const isEnvelope = value && typeof value === 'object' && 'spots' in value;
    if (Array.isArray(value) || isEnvelope) return Core.normalizeItinerary(value);
    if (!value || typeof value !== 'object') {
        throw new TypeError('补全结果必须是景点对象、景点数组或包含 spots 数组的对象');
    }
    return Core.normalizeItinerary([value]);
}

function validateQuality(spots) {
    const quality = Core.auditItineraryQuality(spots);
    if (quality.invalidCoordinates.length || quality.duplicateNames.length) {
        throw httpError({
            status: 502,
            code: 'QUALITY_FAILED',
            message: 'AI 返回的景点坐标或名称质量不合格。',
            details: quality
        });
    }
    return quality;
}

function buildTripData({ input, report, quality, adcode }) {
    return {
        id: String(Date.now()),
        dest: input.dest,
        days: input.days,
        ...(input.startDate ? { startDate: input.startDate } : {}),
        ...(adcode ? { adcode } : {}),
        title: `${input.dest} ${input.days}日完整行程`,
        budget: '费用待核实',
        overview: `已校验完整性：${input.days} 天共 ${report.validSpots.length} 个停靠点，上午/下午/晚上均已覆盖。`,
        preferences: input.preferences,
        quality,
        route: buildRouteSummary(report.validSpots),
        spots: Core.sortItinerary(report.validSpots)
    };
}

module.exports = { createPlanService };
