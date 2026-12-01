'use strict';

const Core = require('../../planner-core.js');
const { amapText, parseLocation } = require('./amap-client.cjs');
const { httpError } = require('./http-errors.cjs');

const IDEAS_TEMPERATURE = 0.7;
const IDEA_COUNT = 5;
const FORECAST_DAYS = 4;
const DAY_MS = 86_400_000;
const THEMES = ['经典地标+在地体验', '美食夜景', '亲子轻松', '自然风光', '博物馆人文'];
const SCOPES = { any: '不限', near: '周边短途（单程 3 小时内）', domestic: '国内', abroad: '出境' };

// “推荐去哪玩”：模型按出发地、天数、日期和偏好推荐目的地；有高德 Key 时补真实距离和天气
function createDestinationIdeas({ provider, amap, weather, now = () => new Date() }) {
    return async function suggest(input, options = {}) {
        const { signal } = options;
        const today = localDate(now());
        const raw = await provider.completeJSON(buildIdeasPrompt({ ...input, today }), IDEAS_TEMPERATURE, { signal, modelConfig: input.modelConfig });
        const ideas = normalizeIdeas(raw, input.exclude);
        if (!ideas.length) throw httpError({ status: 502, code: 'INVALID_IDEAS', message: 'AI 没有返回可用的目的地，请换个说法再试' });
        const amapKey = input.sourceConfig?.amapKey;
        if (!amapKey) return { ideas };
        return locateIdeas({ amap, weather, ideas, input, today, amapKey, signal });
    };
}

function buildIdeasPrompt({ origin, days, startDate, scope, wish, preferences, exclude, today }) {
    const when = startDate ? `出发日期 ${startDate}` : `今天是 ${today}，出发时间未定，按最近一两个月考虑`;
    return [
        `帮用户推荐 ${IDEA_COUNT} 个适合去玩的目的地（城市、县或知名景区所在地）。`,
        `出发地：${origin || '未知'}；玩 ${days} 天；${when}；范围：${SCOPES[scope] || SCOPES.any}。`,
        `偏好：节奏${preferences?.pace || '标准'}，预算${preferences?.budget || '均衡'}，主题${preferences?.theme || '不限'}，交通${preferences?.transport || '公共交通优先'}。`,
        wish ? `用户还说：${wish}` : '',
        exclude?.length ? `不要再推荐：${exclude.join('、')}。` : '',
        '规则：',
        '- 结合出发日期的季节、节假日和当季看点（花期、雪景、候鸟、时令美食等），说清楚为什么“这个时候”去合适；',
        `- ${days} 天要玩得过来：路上单程时间要和天数匹配，天数少就推荐近的；`,
        '- 5 个目的地风格尽量不同，至少 1 个相对小众；只写普遍公认、不易过时的信息，不编造活动日期和票价；',
        '- reasons 2～3 条，每条不超过 24 个字；caution 一句话说最需要注意的（人多、温差、高反、闭园等）；',
        `- days 是建议玩几天（1～7 的整数，尽量贴近 ${days}）；budget 是人均总花费（人民币整数，含往返大交通、住宿、门票、吃饭）；`,
        `- transport 写从出发地怎么去和单程大约多久，如“高铁约 2 小时”；theme 从【${THEMES.join('】【')}】里选最贴近的一个。`,
        '只能输出严格 JSON 对象，不要 Markdown，不要解释。',
        '格式：{"ideas":[{"name":"目的地名，可直接用于规划行程","region":"省份或国家","icon":"🏞️","summary":"一句话印象","reasons":["这个时候去的理由"],"days":3,"budget":2500,"transport":"高铁约 2 小时","bestFor":"适合谁","caution":"注意事项","theme":"自然风光"}]}'
    ].filter(Boolean).join('\n');
}

function normalizeIdeas(raw, exclude = []) {
    const items = Array.isArray(raw?.ideas) ? raw.ideas : Array.isArray(raw) ? raw : [];
    const skip = new Set(exclude);
    const seen = new Set();
    return items.map(item => ({
        name: text(item?.name, 20),
        region: text(item?.region, 20),
        icon: text(item?.icon, 4) || '📍',
        summary: text(item?.summary, 40),
        reasons: (Array.isArray(item?.reasons) ? item.reasons : []).map(reason => text(reason, 40)).filter(Boolean).slice(0, 3),
        days: clampDays(item?.days),
        budget: positiveInt(item?.budget),
        transport: text(item?.transport, 30),
        bestFor: text(item?.bestFor, 20),
        caution: text(item?.caution, 40),
        theme: THEMES.includes(item?.theme) ? item.theme : ''
    })).filter(idea => {
        if (!idea.name || skip.has(idea.name) || seen.has(idea.name)) return false;
        seen.add(idea.name);
        return true;
    }).slice(0, IDEA_COUNT);
}

// 高德地理编码：出发地和每个目的地的位置 → 直线距离；出发日期在预报范围内时附上目的地天气
async function locateIdeas({ amap, weather, ideas, input, today, amapKey, signal }) {
    const options = { amapKey, signal };
    const errors = [];
    const geocode = async address => {
        try {
            const data = await amap.request('/v3/geocode/geo', { address }, options);
            const geo = data.geocodes?.[0];
            const point = parseLocation(geo?.location);
            return point ? { ...point, adcode: amapText(geo.adcode) } : null;
        } catch (error) {
            if (signal?.aborted) throw error;
            errors.push(error.message);
            return null;
        }
    };
    const [origin, ...places] = await Promise.all([
        input.origin ? geocode(input.origin) : null,
        ...ideas.map(idea => geocode(`${idea.region}${idea.name}`))
    ]);
    const window = forecastWindow(input.startDate, input.days, today);
    const located = await Promise.all(ideas.map(async (idea, index) => {
        const place = places[index];
        if (!place) return idea;
        const km = origin && Core.isValidCoordinate(origin) ? Math.round(Core.distanceKm(origin, place)) : null;
        const casts = window && place.adcode ? await lookupWeather(weather, place.adcode, window, options) : [];
        return { ...idea, lat: place.lat, lng: place.lng, adcode: place.adcode, ...(km !== null ? { km } : {}), ...(casts.length ? { weather: casts } : {}) };
    }));
    return { ideas: located, ...(errors.length ? { notice: errors[0] } : {}) };
}

// 高德只预报今天起 4 天，行程和预报没有重叠就不查
function forecastWindow(startDate, days, today) {
    if (!startDate) return null;
    const start = Date.parse(`${startDate}T00:00:00Z`);
    const first = Date.parse(`${today}T00:00:00Z`);
    const end = start + (days - 1) * DAY_MS;
    if (end < first || start > first + (FORECAST_DAYS - 1) * DAY_MS) return null;
    return { from: isoDate(new Date(start)), to: isoDate(new Date(end)) };
}

async function lookupWeather(weather, adcode, window, options) {
    try {
        const data = await weather.lookup({ adcode, ...options });
        return data.casts.filter(cast => cast.date >= window.from && cast.date <= window.to);
    } catch (error) {
        if (options.signal?.aborted) throw error;
        return [];
    }
}

function isoDate(date) {
    return date.toISOString().slice(0, 10);
}

// “今天”按服务器本地日期，避免北京时间凌晨算成前一天
function localDate(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function text(value, max) {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function clampDays(value) {
    const days = Math.round(Number(value));
    return Number.isFinite(days) ? Math.min(7, Math.max(1, days)) : null;
}

function positiveInt(value) {
    const number = Math.round(Number(value));
    return Number.isFinite(number) && number > 0 ? number : null;
}

module.exports = { createDestinationIdeas, buildIdeasPrompt, normalizeIdeas, forecastWindow, SCOPES };
