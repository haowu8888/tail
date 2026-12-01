'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { createSourceEnricher } = require('./review-sources.cjs');
const { createHttpServer } = require('./node-http.cjs');
const { createSharedPlans } = require('./shared-plans.cjs');
const { createPlanService } = require('./plan-service.cjs');
const { createPlanStream } = require('./plan-stream.cjs');
const { createProvider } = require('./provider.cjs');
const { createModelLister } = require('./model-list.cjs');
const { createSpotTips, createTripGuide } = require('./spot-tips.cjs');
const { createAmapClient } = require('./amap-client.cjs');
const { createLegPlanner } = require('./travel-legs.cjs');
const { createWeather } = require('./weather.cjs');
const { createShareStore } = require('./share-store.cjs');
const { createSpotLookup } = require('./spot-lookup.cjs');
const { createDestinationIdeas, SCOPES } = require('./destination-ideas.cjs');
const { validateModelSettings, validateSourceSettings, createConfiguredProvider } = require('./model-settings.cjs');
const { httpError, json, errorResponse } = require('./http-errors.cjs');
const PlannerCore = require('../../planner-core.js');

const ROOT = path.resolve(__dirname, '../..');
const DEFAULT_PUBLIC_DIR = path.join(ROOT, 'public');
const DEFAULT_DATA_DIR = path.join(ROOT, 'data');
const MAX_LEG_PAIRS = 40;
const MAX_DAYS = 7;
const MAX_PREFERENCE_LENGTH = 40;
const MAX_WISH_LENGTH = 100;
const MAX_IDEA_EXCLUDE = 30;
const DEFAULT_RATE_LIMIT_MAX = 30;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml; charset=utf-8',
    '.ico': 'image/x-icon'
};

function createApp(options = {}) {
    const config = options.config || {};
    const provider = createConfiguredProvider({
        config,
        provider: options.provider || createProvider(config),
        providerFactory: options.providerFactory || (settings => createProvider(settings))
    });
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const amap = createAmapClient(config, fetchImpl);
    const sourceEnricher = createSourceEnricher(config, fetchImpl, amap);
    const legPlanner = createLegPlanner({ amap });
    const weather = createWeather({ amap });
    const buildTrip = createSharedPlans(createPlanService({ config, provider, sourceEnricher, tripGuide: createTripGuide({ provider }), legPlanner, weather }));
    const lookupSpot = createSpotLookup({ provider, sourceEnricher });
    const suggestIdeas = createDestinationIdeas({ provider, amap, weather, now: options.now });
    const shares = createShareStore({ dir: config.dataDir ? path.join(config.dataDir, 'shares') : path.join(DEFAULT_DATA_DIR, 'shares') });
    const publicDir = normalizePublicDir(config.publicDir);
    const enforceRateLimit = createRateLimiter(config);
    const listModels = createModelLister({ config, fetchImpl: options.fetchImpl || globalThis.fetch });
    const buildTips = createSpotTips({ config, provider });
    const services = { provider, buildTrip, buildTips, listModels, lookupSpot, suggestIdeas, legPlanner, weather, shares };
    const fetch = (request, context = {}) => routeRequest({ request, context, config, services, publicDir, enforceRateLimit });
    function listen(port, callback) {
        return createHttpServer(fetch).listen(port, callback);
    }
    return { fetch, listen };
}

async function routeRequest({ request, context, config, services, publicDir, enforceRateLimit }) {
    const { provider, buildTrip, buildTips, listModels } = services;
    try {
        const { pathname } = new URL(request.url);
        if (pathname === '/health') return json({ ok: true });
        if (pathname === '/api/config') return json(clientConfig(config));
        if (pathname === '/api/models' && request.method === 'POST') {
            enforceRateLimit(context);
            const raw = await readJSON(request);
            return json(await listModels(raw?.modelConfig, request.signal));
        }
        if (pathname === '/api/test' && request.method === 'POST') {
            enforceRateLimit(context);
            const raw = request.body ? await readJSON(request) : {};
            await provider.completeJSON('输出 [{"ok":true}]', 0, {
                signal: request.signal, modelConfig: validateModelSettings(raw.modelConfig)
            });
            return json({ ok: true });
        }
        if (pathname === '/api/spot-tips' && request.method === 'POST') {
            enforceRateLimit(context);
            const raw = await readJSON(request);
            return json({ tips: await buildTips(validateTipsInput(raw), { signal: request.signal }) });
        }
        if (pathname === '/api/spot' && request.method === 'POST') {
            enforceRateLimit(context);
            const raw = await readJSON(request);
            return json({ spot: await services.lookupSpot(validateSpotInput(raw), { signal: request.signal }) });
        }
        if (pathname === '/api/ideas' && request.method === 'POST') {
            enforceRateLimit(context);
            const raw = await readJSON(request);
            return json(await services.suggestIdeas(validateIdeasInput(raw), { signal: request.signal }));
        }
        if (pathname === '/api/legs' && request.method === 'POST') {
            enforceRateLimit(context);
            const raw = await readJSON(request);
            const amapKey = requireAmapKey(raw);
            const legs = await services.legPlanner.planLegs(validatePairs(raw?.pairs), {
                amapKey, signal: request.signal, transport: clean(raw?.transport, ''), city: clean(raw?.city, '')
            });
            return json({ legs });
        }
        if (pathname === '/api/weather' && request.method === 'POST') {
            enforceRateLimit(context);
            const raw = await readJSON(request);
            const amapKey = requireAmapKey(raw);
            const dest = clean(raw?.dest, '');
            const adcode = /^\d{6}$/.test(String(raw?.adcode || '')) ? String(raw.adcode) : '';
            if (!dest && !adcode) throw badRequest('目的地不能为空');
            return json(await services.weather.lookup({ dest, adcode, amapKey, signal: request.signal }));
        }
        if (pathname === '/api/share' && request.method === 'POST') {
            enforceRateLimit(context);
            const raw = await readJSON(request);
            return json({ id: await services.shares.save(raw?.trip) });
        }
        const shareMatch = pathname.match(/^\/api\/share\/([^/]+)$/);
        if (shareMatch && request.method === 'GET') return json({ trip: await services.shares.load(shareMatch[1]) });
        const isPlan = pathname === '/api/plan' || pathname === '/api/plan/stream';
        if (isPlan && request.method === 'POST') {
            enforceRateLimit(context);
            const input = await readPlanInput(request);
            if (pathname.endsWith('/stream')) return createPlanStream({ input, buildTrip, signal: request.signal });
            const trip = await buildTrip(input, { signal: request.signal });
            return json({ trip, cached: Boolean(trip.cached) });
        }
        if (request.method === 'GET') return await serveStatic(pathname, publicDir);
        throw httpError({ status: 405, code: 'METHOD_NOT_ALLOWED', message: '不支持的请求方法' });
    } catch (error) {
        return errorResponse(error);
    }
}

function clientConfig(config) {
    return {
        sources: {
            xiaohongshu: Boolean(config.xhsSearchApiUrl),
            dianping: Boolean(config.dianpingSearchApiUrl)
        }
    };
}

function createRateLimiter(config) {
    const buckets = new Map();
    const max = Number(config.rateLimitMax || DEFAULT_RATE_LIMIT_MAX);
    const windowMs = Number(config.rateLimitWindowMs || DEFAULT_RATE_LIMIT_WINDOW_MS);
    return context => {
        const ip = context.remoteAddress || 'local';
        const now = Date.now();
        for (const [key, value] of buckets) {
            if (value.resetAt <= now) buckets.delete(key);
        }
        const previous = buckets.get(ip);
        const bucket = previous && now <= previous.resetAt
            ? { ...previous, count: previous.count + 1 }
            : { resetAt: now + windowMs, count: 1 };
        buckets.set(ip, bucket);
        if (bucket.count > max) {
            throw httpError({ status: 429, code: 'RATE_LIMITED', message: '请求太频繁，请稍后再试。' });
        }
    };
}

async function readPlanInput(request) {
    return validatePlanInput(await readJSON(request));
}

async function readJSON(request) {
    let raw;
    try {
        raw = await request.json();
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw badRequest('请求体必须是有效的 JSON');
    }
    return raw;
}

function validatePlanInput(raw) {
    const dest = String(raw?.dest || '').trim();
    const days = Number(raw?.days);
    if (!dest) throw badRequest('目的地不能为空');
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) throw badRequest(`天数必须是 1 到 ${MAX_DAYS} 的整数`);
    const startDate = validateDate(raw?.startDate);
    return {
        dest,
        days,
        ...(startDate ? { startDate } : {}),
        modelConfig: validateModelSettings(raw?.modelConfig),
        sourceConfig: validateSourceSettings(raw?.sourceConfig),
        preferences: {
            pace: clean(raw?.preferences?.pace, '标准'),
            budget: clean(raw?.preferences?.budget, '均衡'),
            theme: clean(raw?.preferences?.theme, '经典地标+在地体验'),
            transport: clean(raw?.preferences?.transport, '公共交通优先')
        }
    };
}

// 出发日期可选，格式 YYYY-MM-DD
function validateDate(value) {
    if (value === undefined || value === null || value === '') return '';
    const text = String(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) throw badRequest('出发日期格式应为 YYYY-MM-DD');
    return text;
}

function validateSpotInput(raw) {
    const dest = clean(raw?.dest, '');
    const name = clean(raw?.name, '');
    if (!dest || !name) throw badRequest('目的地和景点名称不能为空');
    const near = { lat: Number(raw?.near?.lat), lng: Number(raw?.near?.lng) };
    return {
        dest,
        name,
        near,
        modelConfig: validateModelSettings(raw?.modelConfig),
        sourceConfig: validateSourceSettings(raw?.sourceConfig),
        preferences: { budget: clean(raw?.preferences?.budget, '均衡') }
    };
}

// 推荐去哪玩：出发地和想法都可选，换一批时带上已推荐过的目的地
function validateIdeasInput(raw) {
    const days = Number(raw?.days);
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) throw badRequest(`天数必须是 1 到 ${MAX_DAYS} 的整数`);
    const startDate = validateDate(raw?.startDate);
    const exclude = (Array.isArray(raw?.exclude) ? raw.exclude : []).map(name => clean(name, '')).filter(Boolean).slice(0, MAX_IDEA_EXCLUDE);
    return {
        origin: clean(raw?.origin, ''),
        days,
        ...(startDate ? { startDate } : {}),
        scope: Object.hasOwn(SCOPES, raw?.scope) ? raw.scope : 'any',
        wish: String(raw?.wish || '').trim().slice(0, MAX_WISH_LENGTH),
        exclude,
        modelConfig: validateModelSettings(raw?.modelConfig),
        sourceConfig: validateSourceSettings(raw?.sourceConfig),
        preferences: {
            pace: clean(raw?.preferences?.pace, '标准'),
            budget: clean(raw?.preferences?.budget, '均衡'),
            theme: clean(raw?.preferences?.theme, ''),
            transport: clean(raw?.preferences?.transport, '公共交通优先')
        }
    };
}

function requireAmapKey(raw) {
    const amapKey = validateSourceSettings(raw?.sourceConfig)?.amapKey;
    if (!amapKey) throw badRequest('需要先在页面填写高德 Key');
    return amapKey;
}

function validatePairs(value) {
    if (!Array.isArray(value) || value.length > MAX_LEG_PAIRS) throw badRequest(`路段必须是不超过 ${MAX_LEG_PAIRS} 个的数组`);
    const point = item => ({ name: String(item?.name || '').trim().slice(0, 80), lat: Number(item?.lat), lng: Number(item?.lng) });
    return value.map(pair => ({ from: point(pair?.from), to: point(pair?.to) }))
        .filter(pair => pair.from.name && pair.to.name && PlannerCore.isValidCoordinate(pair.from) && PlannerCore.isValidCoordinate(pair.to));
}

function validateTipsInput(raw) {
    const dest = clean(raw?.dest, '');
    const name = clean(raw?.name, '');
    if (!dest || !name) throw badRequest('目的地和景点名称不能为空');
    return { dest, name, category: clean(raw?.category, ''), modelConfig: validateModelSettings(raw?.modelConfig) };
}

function clean(value, defaultValue) {
    return String(value || defaultValue).trim().slice(0, MAX_PREFERENCE_LENGTH);
}

function badRequest(message) {
    return httpError({ status: 400, code: 'BAD_REQUEST', message });
}

async function serveStatic(pathname, publicDir) {
    const requested = pathname === '/' ? '/index.html' : pathname;
    const allowedCore = path.join(ROOT, 'planner-core.js');
    const resolved = requested === '/planner-core.js'
        ? allowedCore
        : path.resolve(path.join(publicDir, decodeURIComponent(requested)));
    const relative = path.relative(publicDir, resolved);
    const outsidePublic = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
    if (resolved !== allowedCore && outsidePublic) {
        throw httpError({ status: 403, code: 'FORBIDDEN', message: '拒绝访问该路径' });
    }
    try {
        const data = await fs.readFile(resolved);
        return new Response(data, {
            // no-cache：每次向服务端确认，代码更新后刷新即可拿到新文件
            headers: { 'content-type': MIME_TYPES[path.extname(resolved)] || 'application/octet-stream', 'cache-control': 'no-cache' }
        });
    } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'EISDIR') throw error;
        throw httpError({ status: 404, code: 'NOT_FOUND', message: '资源不存在' });
    }
}

function normalizePublicDir(value) {
    if (!value) return DEFAULT_PUBLIC_DIR;
    if (value.startsWith('file:')) return fileURLToPath(value);
    const decoded = decodeURIComponent(value).replace(/^\/([A-Za-z]:)/, '$1');
    return path.resolve(decoded);
}

module.exports = { createApp };
