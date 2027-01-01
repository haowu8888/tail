'use strict';

const Core = require('../../planner-core.js');
const { createHash } = require('node:crypto');
const { httpError } = require('./http-errors.cjs');

const TIPS_TEMPERATURE = 0.3;
const DEFAULT_CACHE_TTL_MS = 600_000;
// 每次请求整理的景点数和并发数：块太大单次输出太长，并发太多容易被模型限流
const GUIDE_CHUNK_SIZE = 6;
const GUIDE_CONCURRENCY = 3;

// 景点游玩参考由模型整理，前端明确标注“AI 整理，非真实用户评论”
function createSpotTips({ config, provider }) {
    const cache = new Map();
    return async function buildTips(input, options = {}) {
        const key = createHash('sha256').update(JSON.stringify(input)).digest('hex');
        for (const [entryKey, entry] of cache) {
            if (entry.expiresAt <= Date.now()) cache.delete(entryKey);
        }
        const cached = cache.get(key);
        if (cached) return cached.tips;
        const raw = await provider.completeJSON(buildTipsPrompt(input), TIPS_TEMPERATURE, { signal: options.signal, modelConfig: input.modelConfig });
        const tips = normalizeTips(raw);
        const ttlMs = Number(config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
        if (ttlMs > 0) cache.set(key, { tips, expiresAt: Date.now() + ttlMs });
        return tips;
    };
}

// 生成行程时一并整理每站的游玩参考、人均花费，以及当地每日住宿/餐饮/交通参考价
function createTripGuide({ provider }) {
    return async function guideTrip(trip, options = {}) {
        const { signal, modelConfig, preferences } = options;
        const chunks = chunk(trip.spots, GUIDE_CHUNK_SIZE);
        const ask = async prompt => {
            try {
                return await provider.completeJSON(prompt, TIPS_TEMPERATURE, { signal, modelConfig });
            } catch (error) {
                if (signal?.aborted) throw error;
                return { error: error.message };
            }
        };
        const nights = Number(trip.days) - 1;
        const [results, stayResult] = await Promise.all([
            mapLimit(chunks, GUIDE_CONCURRENCY, spots => ask(buildGuidePrompt({ dest: trip.dest, preferences, spots }))),
            nights > 0 ? ask(buildStayPrompt({ dest: trip.dest, preferences, spots: trip.spots, nights })) : null
        ]);
        const errors = [...results, stayResult].filter(result => result?.error).map(result => result.error);
        const spots = chunks.flatMap((items, index) => mergeGuide(items, results[index]));
        const costBasis = results.map(normalizeCostBasis).find(Boolean) || null;
        const stays = stayResult?.error ? [] : normalizeStayResult(stayResult, nights);
        return { spots, costBasis, stays, errors };
    };
}

// 住宿建议：每晚住在当天最后一站和第二天第一站之间方便的区域
function buildStayPrompt({ dest, preferences, spots, nights }) {
    const days = Array.from({ length: nights + 1 }, (_, index) => {
        const day = `第${index + 1}天`;
        return `${day}：${spots.filter(spot => spot.day === day).map(spot => `${spot.period}【${spot.name}】`).join('、')}`;
    });
    const bookedHotel = preferences?.hotel ? `用户已订/倾向住宿位置：${preferences.hotel}。请优先围绕该区域给出连住建议，或在明显需要换区域时再推荐替代区域。` : '';
    return [
        `为【${dest}】这份行程推荐每晚的住宿区域。预算倾向：${preferences?.budget || '均衡'}。`,
        bookedHotel,
        ...days,
        `规则：第1天到第${nights}天每晚各推荐 1 个住宿区域（商圈、街道或景区附近，不写具体酒店名）。`,
        '- 区域要靠近当天最后一站或第二天第一站，交通方便；能连住就推荐同一区域，少换酒店。',
        '- reason 不超过 20 个字，说明为什么住这里；price 是每人每晚参考价（人民币整数，两人一间折算）。',
        '只能输出严格 JSON 对象，不要 Markdown，不要解释。',
        '格式：{"stays":[{"day":"第1天","area":"住宿区域","reason":"离第二天首站近","price":200}]}'
    ].filter(Boolean).join('\n');
}

function normalizeStayResult(result, nights) {
    const items = Array.isArray(result?.stays) ? result.stays : Array.isArray(result) ? result : [];
    const stays = Core.normalizeStays(items).filter(stay => Number(stay.day.match(/\d+/)[0]) <= nights);
    return [...new Map(stays.map(stay => [stay.day, stay])).values()];
}

function buildTipsPrompt({ dest, name, category }) {
    return [
        `为【${dest}】的【${name}】${category ? `（${category}）` : ''}整理游玩参考，给第一次去的游客看。`,
        '只写普遍公认、不易过时的信息；不要编造具体票价、营业时间、电话或用户评论原文；拿不准就不写。',
        '每条不超过 30 个字，口语化、具体。',
        '只能输出严格 JSON 对象，不要 Markdown，不要解释。',
        '格式：{"summary":"一句话印象","highlights":["亮点1","亮点2"],"tips":["注意事项或避坑1","注意事项2"],"duration":"建议游玩时长","bestTime":"推荐时段或季节","suitable":"适合人群"}'
    ].join('\n');
}

function buildGuidePrompt({ dest, preferences, spots }) {
    const list = spots.map((spot, index) => `${index + 1}. ${spot.day}${spot.period}【${spot.name}】${spot.tag ? `（${spot.tag}）` : ''}`).join('\n');
    return [
        `为【${dest}】行程里的以下景点整理游玩参考和人均花费，给第一次去的游客看。预算倾向：${preferences?.budget || '均衡'}。`,
        list,
        '规则：',
        '- 只写普遍公认、不易过时的信息；不要编造营业时间、电话或用户评论原文；拿不准就不写。每条不超过 30 个字。',
        '- cost 是该站每人大约要花的钱（人民币整数）：门票、必要的体验项目或本站特色消费；免费景点填 0；正餐不算在这里。',
        '- costNote 用几个字说明 cost 包含什么，如“门票”“乌篷船+门票”“免费”。',
        '- daily 是当地每人每天参考花费（人民币整数，符合预算倾向）：hotel 住宿（按两人一间折算到每人）、food 三餐、transport 市内交通。',
        '- spots 按上面的顺序逐个返回，name 照抄。',
        '只能输出严格 JSON 对象，不要 Markdown，不要解释。',
        '格式：{"spots":[{"name":"景点名","cost":60,"costNote":"门票","tips":{"summary":"一句话印象","highlights":["亮点"],"tips":["注意事项或避坑"],"duration":"建议游玩时长","bestTime":"推荐时段或季节","suitable":"适合人群"}}],"daily":{"hotel":200,"food":120,"transport":30}}'
    ].join('\n');
}

function mergeGuide(spots, result) {
    const items = Array.isArray(result?.spots) ? result.spots : Array.isArray(result) ? result : [];
    return spots.map((spot, index) => {
        const item = items.find(entry => String(entry?.name || '').trim() === spot.name) || items[index];
        if (!item || typeof item !== 'object') return {};
        return {
            cost: Core.normalizeSpotCost(item.cost),
            costNote: String(item.costNote || '').trim(),
            tips: Core.normalizeSpotTips(item.tips)
        };
    });
}

function normalizeCostBasis(result) {
    const daily = result?.daily;
    if (!daily || typeof daily !== 'object') return null;
    const basis = {
        hotel: Core.normalizeSpotCost(daily.hotel),
        food: Core.normalizeSpotCost(daily.food),
        transport: Core.normalizeSpotCost(daily.transport)
    };
    return Object.values(basis).some(value => value !== null) ? basis : null;
}

function normalizeTips(raw) {
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (!value || typeof value !== 'object') throw httpError({ status: 502, code: 'INVALID_TIPS', message: 'AI 返回的游玩参考格式无效' });
    const tips = Core.normalizeSpotTips(value);
    if (!tips) throw httpError({ status: 502, code: 'INVALID_TIPS', message: 'AI 没有返回可用的游玩参考' });
    return tips;
}

function chunk(items, size) {
    return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

async function mapLimit(items, limit, task) {
    const results = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const index = next++;
            results[index] = await task(items[index], index);
        }
    });
    await Promise.all(workers);
    return results;
}

module.exports = { createSpotTips, createTripGuide, buildTipsPrompt, buildGuidePrompt, buildStayPrompt, normalizeTips };
