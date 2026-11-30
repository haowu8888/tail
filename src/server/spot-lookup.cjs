'use strict';

const Core = require('../../planner-core.js');
const { httpError } = require('./http-errors.cjs');

const SPOT_TEMPERATURE = 0.2;

// “换成 / 手动改”只查这一个景点：一次模型调用拿坐标、简介、费用和游玩参考，同时查高德
function createSpotLookup({ provider, sourceEnricher }) {
    return async function lookupSpot(input, options = {}) {
        const { signal } = options;
        const near = Core.isValidCoordinate(input.near || {}) ? input.near : { lat: NaN, lng: NaN };
        const [raw, enriched] = await Promise.all([
            provider.completeJSON(buildSpotPrompt(input), SPOT_TEMPERATURE, { signal, modelConfig: input.modelConfig }),
            sourceEnricher.enrichTrip({ dest: input.dest, spots: [{ name: input.name, ...near }] }, { signal, amapKey: input.sourceConfig?.amapKey })
        ]);
        signal?.throwIfAborted();
        const value = Array.isArray(raw) ? raw[0] : raw?.spot || raw;
        if (!value || typeof value !== 'object') throw invalidSpot('AI 返回的景点格式无效');
        const amap = enriched.spots[0];
        const [spot] = Core.normalizeItinerary([{ ...value, name: input.name, day: '第1天', period: '上午', sources: amap.sources }]);
        // 高德找到的位置（离原来那站 50km 内）优先，其次用 AI 坐标
        const located = amap.located ? { lat: amap.lat, lng: amap.lng } : spot;
        if (!Core.isValidCoordinate(located)) throw invalidSpot(`没查到“${input.name}”的坐标`);
        return { ...spot, lat: located.lat, lng: located.lng };
    };
}

function buildSpotPrompt({ dest, name, preferences }) {
    return [
        `给出【${dest}】的【${name}】的景点信息，用于加入旅行行程。预算倾向：${preferences?.budget || '均衡'}。`,
        '坐标必须真实；只写普遍公认、不易过时的信息；不要编造营业时间、电话或用户评论原文；每条不超过 30 个字。',
        'cost 是每人大约要花的钱（人民币整数，门票或本站特色消费，免费填 0）；costNote 几个字说明包含什么。',
        '只能输出严格 JSON 对象，不要 Markdown，不要解释。',
        `格式：{"name":"${name}","lat":纬度数字,"lng":经度数字,"tag":"分类","icon":"📍","desc":"20字以内亮点","cost":60,"costNote":"门票","tips":{"summary":"一句话印象","highlights":["亮点"],"tips":["注意事项或避坑"],"duration":"建议游玩时长","bestTime":"推荐时段或季节","suitable":"适合人群"}}`
    ].join('\n');
}

function invalidSpot(message) {
    return httpError({ status: 502, code: 'INVALID_SPOT', message });
}

module.exports = { createSpotLookup, buildSpotPrompt };
