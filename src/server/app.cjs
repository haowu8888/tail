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
const { createGeocode } = require('./geocode.cjs');
const { createLegPlanner } = require('./travel-legs.cjs');
const { createWeather } = require('./weather.cjs');
const { createShareStore } = require('./share-store.cjs');
const { createSpotLookup } = require('./spot-lookup.cjs');
const { createDestinationIdeas, SCOPES } = require('./destination-ideas.cjs');
const { createConfiguredProvider } = require('./model-settings.cjs');
const { httpError, json, errorResponse } = require('./http-errors.cjs');
const { openDatabase } = require('./db.cjs');
const { createMetrics } = require('./metrics.cjs');
const { createTripsStore } = require('./trips-store.cjs');
const { createNearbyFood } = require('./nearby-food.cjs');
const { createPlanRefiner } = require('./plan-refine.cjs');
const { createAccounts } = require('./accounts.cjs');
const { createSettingsStore } = require('./settings-store.cjs');
const { createAccountRoutes, unauthorized } = require('./account-routes.cjs');
const { createAdminRoutes } = require('./admin-routes.cjs');
const { createPassClient } = require('./pass-client.cjs');
const { createPassRoutes } = require('./pass-routes.cjs');
const { createSeoRoutes } = require('./seo-routes.cjs');
const { readSessionToken, assertSameOrigin, clientIp } = require('./session.cjs');
const PlannerCore = require('../../planner-core.js');

const ROOT = path.resolve(__dirname, '../..');
const DEFAULT_PUBLIC_DIR = path.join(ROOT, 'public');
const DEFAULT_DATA_DIR = path.join(ROOT, 'data');
const MAX_LEG_PAIRS = 40;
const MAX_DAYS = 7;
const MAX_NEARBY_DAYS = 3;
const DEFAULT_RADIUS_KM = 15;
const MIN_RADIUS_KM = 1;
const MAX_RADIUS_KM = 100;
const MAX_PREFERENCE_LENGTH = 40;
const MAX_NOTES_LENGTH = 160;
const MAX_HOTEL_LENGTH = 80;
const MAX_INSTRUCTION_LENGTH = 200;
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
    // 不传数据库路径时用内存库（测试）；服务端由 server.cjs 传 data/app.sqlite
    const db = options.db || openDatabase(options.databasePath);
    const settings = createSettingsStore({ db });
    const metrics = createMetrics({ db });
    const provider = createConfiguredProvider({
        config,
        metrics,
        getFallbackModel: () => settings.fallbackModel(),
        provider: options.provider || createProvider(config),
        providerFactory: options.providerFactory || (settings => createProvider(settings))
    });
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const amap = createAmapClient(config, fetchImpl, { metrics });
    const geocode = createGeocode({ amap });
    const sourceEnricher = createSourceEnricher(config, fetchImpl, amap);
    const legPlanner = createLegPlanner({ amap });
    const weather = createWeather({ amap });
    const tripGuide = createTripGuide({ provider });
    const buildTrip = createSharedPlans(createPlanService({ config, provider, sourceEnricher, tripGuide, legPlanner, weather, geocode }));
    const refineTrip = createPlanRefiner({ provider, sourceEnricher, legPlanner, tripGuide });
    const lookupSpot = createSpotLookup({ provider, sourceEnricher });
    const nearbyFood = createNearbyFood({ amap });
    const suggestIdeas = createDestinationIdeas({ provider, amap, weather, now: options.now });
    const shares = createShareStore({ dir: config.dataDir ? path.join(config.dataDir, 'shares') : path.join(DEFAULT_DATA_DIR, 'shares'), db });
    const tripsStore = createTripsStore({ db });
    const publicDir = normalizePublicDir(config.publicDir);
    const enforceRateLimit = createRateLimiter(config);
    const listModels = createModelLister({ config, fetchImpl: options.fetchImpl || globalThis.fetch });
    const buildTips = createSpotTips({ config, provider });
    // 三项都配了就改用 Haowu 通行证登录和余额
    const pass = config.passUrl && config.passClientId && config.passClientSecret
        ? createPassClient({ url: config.passUrl, clientId: config.passClientId, clientSecret: config.passClientSecret, fetchImpl: options.passFetchImpl || globalThis.fetch })
        : null;
    const accounts = createAccounts({ db, settings, pass });
    const accountRoutes = createAccountRoutes({ accounts, config, tripsStore });
    const adminRoutes = createAdminRoutes({ db, accounts, settings, provider, listModels, metrics });
    const passRoutes = createPassRoutes({ accounts, pass, config });
    const seoRoutes = createSeoRoutes({ config, shares });
    const services = { db, provider, buildTrip, refineTrip, buildTips, lookupSpot, nearbyFood, suggestIdeas, legPlanner, weather, geocode, shares, tripsStore, settings, accounts, accountRoutes, adminRoutes, passRoutes, seoRoutes, pass, metrics };
    const fetch = (request, context = {}) => routeRequest({ request, context, config, services, publicDir, enforceRateLimit });
    function listen(port, callback) {
        return createHttpServer(fetch).listen(port, callback);
    }
    return { fetch, listen, db, accounts };
}

async function routeRequest({ request, context, config, services, publicDir, enforceRateLimit }) {
    const { buildTrip, buildTips, settings, accounts } = services;
    try {
        const { pathname } = new URL(request.url);
        if (pathname === '/health') return json({ ok: true });
        if (pathname.startsWith('/auth/')) return await services.passRoutes({ request, pathname });
        if ((request.method === 'GET' || request.method === 'HEAD') && !pathname.startsWith('/api/')) {
            const seo = await services.seoRoutes({ request, pathname });
            const res = seo || await serveStatic(pathname, publicDir);
            if (request.method === 'HEAD') {
                await res.body?.cancel();
                return new Response(null, { status: res.status, headers: res.headers });
            }
            return res;
        }
        assertSameOrigin(request);
        if (pathname === '/api/analytics/event' && request.method === 'POST') {
            return await recordAnalyticsEvent({ request, context, config, services, enforceRateLimit });
        }
        const user = accounts.resolve(readSessionToken(request));
        if (pathname === '/api/config') return json(clientConfig(config, settings, services.pass));
        const routed = await services.accountRoutes({ request, context, pathname, user, readJSON })
            || await services.adminRoutes({ request, pathname, user, readJSON });
        if (routed) return routed;
        const shareMatch = pathname.match(/^\/api\/share\/([^/]+)$/);
        if (shareMatch && request.method === 'GET') return json({ trip: await services.shares.load(shareMatch[1]) });
        // 以下接口都要登录：模型和高德 Key 用后台配置，按次扣积分
        if (request.method === 'POST' && !user) throw unauthorized();
        const server = { modelConfig: settings.model(), sourceConfig: settings.sourceConfig() };
        const paid = (action, detail, run) => runPaid({ accounts, user, action, detail, signal: request.signal, run });
        if (pathname === '/api/spot-tips' && request.method === 'POST') {
            enforceRateLimit(request, context, user);
            const input = { ...validateTipsInput(await readJSON(request)), ...server };
            return json({ tips: await paid('tips', input.name, () => buildTips(input, { signal: request.signal })) });
        }
        if (pathname === '/api/spot' && request.method === 'POST') {
            enforceRateLimit(request, context, user);
            const input = { ...validateSpotInput(await readJSON(request)), ...server };
            return json({ spot: await paid('spot', input.name, () => services.lookupSpot(input, { signal: request.signal })) });
        }
        if (pathname === '/api/ideas' && request.method === 'POST') {
            enforceRateLimit(request, context, user);
            const input = { ...validateIdeasInput(await readJSON(request)), ...server };
            return json(await paid('ideas', input.origin ? `从${input.origin}出发` : '', () => services.suggestIdeas(input, { signal: request.signal })));
        }
        if (pathname === '/api/legs' && request.method === 'POST') {
            enforceRateLimit(request, context, user);
            const raw = await readJSON(request);
            const amapKey = requireAmapKey(settings);
            const legs = await services.legPlanner.planLegs(validatePairs(raw?.pairs), {
                amapKey, signal: request.signal, transport: clean(raw?.transport, ''), city: clean(raw?.city, '')
            });
            return json({ legs });
        }
        if (pathname === '/api/geocode/reverse' && request.method === 'POST') {
            enforceRateLimit(request, context, user);
            const raw = await readJSON(request);
            const amapKey = requireAmapKey(settings);
            const { lat, lng, coordType } = validateReverseGeocodeInput(raw);
            return json({ location: await services.geocode.reverse({ lat, lng, coordType, amapKey, signal: request.signal }) });
        }
        if (pathname === '/api/weather' && request.method === 'POST') {
            enforceRateLimit(request, context, user);
            const raw = await readJSON(request);
            const amapKey = requireAmapKey(settings);
            const dest = clean(raw?.dest, '');
            const adcode = /^\d{6}$/.test(String(raw?.adcode || '')) ? String(raw.adcode) : '';
            if (!dest && !adcode) throw badRequest('目的地不能为空');
            return json(await services.weather.lookup({ dest, adcode, amapKey, signal: request.signal }));
        }
        if (pathname === '/api/nearby-food' && request.method === 'POST') {
            enforceRateLimit(request, context, user);
            const raw = await readJSON(request);
            const amapKey = requireAmapKey(settings);
            const lat = Number(raw?.lat);
            const lng = Number(raw?.lng);
            if (!PlannerCore.isValidCoordinate({ lat, lng })) throw badRequest('景点坐标无效');
            const items = await services.nearbyFood.search({
                lat,
                lng,
                radius: raw?.radius,
                keywords: raw?.keywords,
                amapKey,
                signal: request.signal
            });
            return json({ items });
        }
        if (pathname === '/api/plan/refine' && request.method === 'POST') {
            enforceRateLimit(request, context, user);
            const input = { ...validateRefineInput(await readJSON(request)), ...server };
            const label = `${input.trip.dest} · ${input.instruction.slice(0, 24)}`;
            return json(await paid('refine', label, () => services.refineTrip(input, { signal: request.signal })));
        }
        if (pathname === '/api/share' && request.method === 'POST') {
            enforceRateLimit(request, context, user);
            const raw = await readJSON(request);
            const isPublic = raw?.isPublic === undefined ? true : Boolean(raw.isPublic);
            return json({ id: await services.shares.save(raw?.trip, { isPublic }) });
        }
        const isPlan = pathname === '/api/plan' || pathname === '/api/plan/stream';
        if (isPlan && request.method === 'POST') {
            enforceRateLimit(request, context, user);
            const input = { ...validatePlanInput(await readJSON(request)), ...server };
            const chargeLabel = input.origin ? `附近·${input.origin.name} ${input.days} 天` : `${input.dest} ${input.days} 天`;
            const charge = await accounts.charge(user, 'plan', chargeLabel, input.days);
            const charged = (value, options) => refundOnFailure({ accounts, charge, signal: options.signal, run: () => buildTrip(value, options) });
            if (pathname.endsWith('/stream')) return createPlanStream({ input, buildTrip: charged, signal: request.signal });
            const trip = await charged(input, { signal: request.signal });
            return json({ trip, cached: Boolean(trip.cached) });
        }
        if (pathname.startsWith('/api/')) throw httpError({ status: 404, code: 'NOT_FOUND', message: '接口不存在' });
        throw httpError({ status: 405, code: 'METHOD_NOT_ALLOWED', message: '不支持的请求方法' });
    } catch (error) {
        return errorResponse(error);
    }
}

function clientConfig(config, settings, pass) {
    const { welcome, ...pricing } = settings.pricing();
    const site = settings.site();
    return {
        sources: {
            xiaohongshu: Boolean(config.xhsSearchApiUrl),
            dianping: Boolean(config.dianpingSearchApiUrl)
        },
        modelReady: Boolean(settings.model()),
        amap: Boolean(settings.amapKey()),
        pricing,
        welcome,
        allowRegister: site.allowRegister,
        // 接了通行证：登录跳通行证，充值去通行证账号中心
        pass: pass ? { centerUrl: `${pass.url}/` } : null
    };
}

// 先扣积分再调用；失败（不是用户自己取消）就退回
async function runPaid({ accounts, user, action, detail, signal, run }) {
    const charge = await accounts.charge(user, action, detail);
    return refundOnFailure({ accounts, charge, signal, run });
}

async function refundOnFailure({ accounts, charge, signal, run }) {
    try {
        return await run();
    } catch (error) {
        if (!signal?.aborted) {
            // 退回失败不能盖住原来的错误，记日志后由管理员补
            await accounts.refund(charge).catch(refundError => console.error('退回积分失败', charge, refundError.message));
        }
        throw error;
    }
}

// 登录用户按账号限流，其余按客户端 IP
function createRateLimiter(config) {
    const buckets = new Map();
    const max = Number(config.rateLimitMax || DEFAULT_RATE_LIMIT_MAX);
    const windowMs = Number(config.rateLimitWindowMs || DEFAULT_RATE_LIMIT_WINDOW_MS);
    return (request, context, user) => {
        const ip = user ? `user:${user.id}` : clientIp(request, context, config);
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
    const origin = validateOriginInput(raw?.origin);
    const dest = String(raw?.dest || '').trim() || origin?.city || origin?.name || '';
    const days = Number(raw?.days);
    const maxDays = origin ? MAX_NEARBY_DAYS : MAX_DAYS;
    if (!dest) throw badRequest(origin ? '请先定位当前位置或手动输入所在位置' : '目的地不能为空');
    if (!Number.isInteger(days) || days < 1 || days > maxDays) throw badRequest(`天数必须是 1 到 ${maxDays} 的整数`);
    const startDate = validateDate(raw?.startDate);
    const notes = String(raw?.preferences?.notes || '').trim().slice(0, MAX_NOTES_LENGTH);
    const hotel = String(raw?.preferences?.hotel || '').trim().slice(0, MAX_HOTEL_LENGTH);
    return {
        dest,
        days,
        ...(origin ? { origin } : {}),
        ...(startDate ? { startDate } : {}),
        preferences: {
            pace: clean(raw?.preferences?.pace, '标准'),
            budget: clean(raw?.preferences?.budget, '均衡'),
            theme: clean(raw?.preferences?.theme, '经典地标+在地体验'),
            transport: clean(raw?.preferences?.transport, '公共交通优先'),
            ...(notes ? { notes } : {}),
            ...(hotel ? { hotel } : {})
        }
    };
}

function validateRefineInput(raw) {
    const trip = raw?.trip;
    if (!trip || typeof trip !== 'object' || typeof trip.dest !== 'string' || !Array.isArray(trip.spots) || !trip.spots.length) {
        throw badRequest('需要传入当前完整行程才能微调');
    }
    const instruction = String(raw?.instruction || '').trim().slice(0, MAX_INSTRUCTION_LENGTH);
    if (!instruction) throw badRequest('请填写想怎么调整行程');
    return { trip, instruction };
}

function validateOriginInput(raw) {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('当前位置参数格式不对');
    const hasLat = raw.lat !== undefined && raw.lat !== null && raw.lat !== '';
    const hasLng = raw.lng !== undefined && raw.lng !== null && raw.lng !== '';
    if (hasLat !== hasLng) throw badRequest('经纬度必须同时提供');
    const coords = hasLat ? { lat: Number(raw.lat), lng: Number(raw.lng) } : null;
    if (coords && !PlannerCore.isValidCoordinate(coords)) throw badRequest('当前位置坐标无效');
    const radius = raw.radiusKm === undefined || raw.radiusKm === null || raw.radiusKm === '' ? DEFAULT_RADIUS_KM : Number(raw.radiusKm);
    if (!Number.isFinite(radius) || radius < MIN_RADIUS_KM || radius > MAX_RADIUS_KM) {
        throw badRequest(`游玩范围必须在 ${MIN_RADIUS_KM} 到 ${MAX_RADIUS_KM} 公里之间`);
    }
    const name = String(raw.name || '').trim().slice(0, 80);
    const address = String(raw.address || '').trim().slice(0, 120);
    const city = clean(raw.city, '');
    const district = clean(raw.district, '');
    const adcode = /^\d{6}$/.test(String(raw.adcode || '')) ? String(raw.adcode) : '';
    if (!name && !city && !address && !coords) throw badRequest('请先定位当前位置或手动输入所在位置');
    const coordType = raw.coordType === 'gcj02' ? 'gcj02' : 'wgs84';
    return {
        name: name || district || city || PlannerCore.ORIGIN_NAME,
        ...(address ? { address } : {}),
        ...(city ? { city } : {}),
        ...(district ? { district } : {}),
        ...(adcode ? { adcode } : {}),
        ...(coords ? { ...coords, coordType } : {}),
        radiusKm: Math.round(radius)
    };
}

function validateReverseGeocodeInput(raw) {
    const lat = Number(raw?.lat);
    const lng = Number(raw?.lng);
    if (!PlannerCore.isValidCoordinate({ lat, lng })) throw badRequest('定位坐标无效');
    const coordType = raw?.coordType === 'gcj02' ? 'gcj02' : 'wgs84';
    return { lat, lng, coordType };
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
        preferences: {
            pace: clean(raw?.preferences?.pace, '标准'),
            budget: clean(raw?.preferences?.budget, '均衡'),
            theme: clean(raw?.preferences?.theme, ''),
            transport: clean(raw?.preferences?.transport, '公共交通优先')
        }
    };
}

function requireAmapKey(settings) {
    const amapKey = settings.amapKey();
    if (!amapKey) throw badRequest('管理员还没有在后台配置高德 Key');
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
    return { dest, name, category: clean(raw?.category, '') };
}

function clean(value, defaultValue) {
    return String(value || defaultValue).trim().slice(0, MAX_PREFERENCE_LENGTH);
}

function badRequest(message) {
    return httpError({ status: 400, code: 'BAD_REQUEST', message });
}

async function serveStatic(pathname, publicDir) {
    const requested = pathname === '/' ? '/index.html' : pathname === '/admin' ? '/admin.html' : pathname;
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

const BOT_UA_PATTERN = /bot|crawl|spider|slurp|preview|headless|curl|wget|python|httpclient/i;

async function recordAnalyticsEvent({ request, context, config, services, enforceRateLimit }) {
    const ua = request.headers.get('user-agent') || '';
    if (BOT_UA_PATTERN.test(ua)) return json({ ok: true, counted: false });
    enforceRateLimit(request, context, null);
    const raw = await readJSON(request).catch(() => ({}));
    const event = String(raw?.event || 'pageview').trim().slice(0, 40).replace(/[^a-zA-Z0-9_:-]/g, '') || 'pageview';
    const reqPath = String(raw?.path || '/').trim().slice(0, 120) || '/';
    const day = new Date().toISOString().slice(0, 10);
    if (services.db) {
        services.db.prepare(
            'INSERT INTO analytics_daily (day, event, path, count) VALUES (?, ?, ?, 1) ON CONFLICT(day, event, path) DO UPDATE SET count = count + 1'
        ).run(day, event, reqPath);
    }
    return json({ ok: true, counted: true });
}

module.exports = { createApp };
