'use strict';

const { httpError, json } = require('./http-errors.cjs');
const { validateModelSettings } = require('./model-settings.cjs');

const PAGE_SIZE = 50;

// /api/admin/*：只有管理员能访问
function createAdminRoutes({ db, accounts, settings, provider, listModels, metrics = null }) {
    const routes = [
        ['GET', /^\/api\/admin\/summary$/, () => summary(db, settings, metrics)],
        ['GET', /^\/api\/admin\/analytics$/, () => analyticsSummary(db, metrics)],
        ['GET', /^\/api\/admin\/users$/, ({ url }) => listUsers(db, url.searchParams)],
        ['POST', /^\/api\/admin\/users\/(\d+)\/points$/, async ({ id, body }) => {
            const balance = await accounts.adjust(id, Number(body?.delta), String(body?.note || '').trim().slice(0, 60));
            return { balance };
        }],
        ['POST', /^\/api\/admin\/users\/(\d+)\/disable$/, ({ id, body, user }) => {
            if (id === user.id) throw badRequest('不能停用自己');
            accounts.setDisabled(id, Boolean(body?.disabled));
            return { ok: true };
        }],
        ['POST', /^\/api\/admin\/users\/(\d+)\/password$/, async ({ id, body }) => {
            await accounts.setPassword(id, body?.password);
            return { ok: true };
        }],
        ['GET', /^\/api\/admin\/ledger$/, ({ url }) => listLedger(db, url.searchParams)],
        ['GET', /^\/api\/admin\/settings$/, () => settings.describe()],
        ['PUT', /^\/api\/admin\/settings\/model$/, ({ body }) => { settings.saveModel(body); return settings.describe(); }],
        ['PUT', /^\/api\/admin\/settings\/fallback-model$/, ({ body }) => { settings.saveFallbackModel(body); return settings.describe(); }],
        ['PUT', /^\/api\/admin\/settings\/amap$/, ({ body }) => { settings.saveAmap(body); return settings.describe(); }],
        ['PUT', /^\/api\/admin\/settings\/pricing$/, ({ body }) => { settings.savePricing(body); return settings.describe(); }],
        ['PUT', /^\/api\/admin\/settings\/site$/, ({ body }) => { settings.saveSite(body); return settings.describe(); }],
        // 测试连接和获取模型：API Key 留空时用已保存的
        ['POST', /^\/api\/admin\/settings\/test$/, async ({ body, signal }) => {
            await provider.completeJSON('输出 [{"ok":true}]', 0, { signal, noFallback: true, modelConfig: validateModelSettings(settings.withSavedKey(body)) });
            return { ok: true };
        }],
        ['POST', /^\/api\/admin\/settings\/test-fallback$/, async ({ body, signal }) => {
            await provider.completeJSON('输出 [{"ok":true}]', 0, { signal, noFallback: true, modelConfig: validateModelSettings(settings.withSavedFallbackKey(body)) });
            return { ok: true };
        }],
        ['POST', /^\/api\/admin\/settings\/models$/, ({ body, signal }) => listModels(settings.withSavedKey(body), signal)]
    ];

    return async function handle({ request, pathname, user, readJSON }) {
        if (!pathname.startsWith('/api/admin/')) return null;
        if (!user) throw httpError({ status: 401, code: 'UNAUTHORIZED', message: '请先登录' });
        if (user.role !== 'admin') throw httpError({ status: 403, code: 'FORBIDDEN', message: '需要管理员权限' });
        for (const [method, pattern, run] of routes) {
            const match = pathname.match(pattern);
            if (!match || request.method !== method) continue;
            const body = method === 'GET' ? undefined : await readJSON(request);
            return json(await run({ url: new URL(request.url), id: match[1] ? Number(match[1]) : undefined, body, user, signal: request.signal }));
        }
        throw httpError({ status: 404, code: 'NOT_FOUND', message: '接口不存在' });
    };
}

function summary(db, settings, metrics) {
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const since = new Date(`${today}T00:00:00+08:00`).toISOString();
    const count = (sql, ...args) => Number(db.prepare(sql).get(...args).total || 0);
    const described = settings.describe();
    const serviceMetrics = metrics ? metrics.summary(14) : { today: {}, daily: [] };
    return {
        users: count('SELECT COUNT(*) AS total FROM users'),
        newUsersToday: count('SELECT COUNT(*) AS total FROM users WHERE created_at >= ?', since),
        pointsOutstanding: count('SELECT SUM(points) AS total FROM users'),
        consumedToday: -count("SELECT SUM(points) AS total FROM point_ledger WHERE type IN ('consume', 'refund') AND created_at >= ?", since),
        plansToday: count("SELECT COUNT(*) AS total FROM point_ledger WHERE type = 'consume' AND note LIKE '生成行程%' AND created_at >= ?", since),
        modelReady: Boolean(described.model),
        fallbackModelReady: Boolean(described.fallbackModel),
        amapReady: Boolean(described.amap),
        metrics: serviceMetrics.today
    };
}

function listUsers(db, params) {
    const query = String(params.get('q') || '').trim().toLowerCase();
    const page = Math.max(1, Number(params.get('page')) || 1);
    const where = query ? 'WHERE email LIKE ?' : '';
    const args = query ? [`%${query.replace(/[%_\\]/g, char => `\\${char}`)}%`] : [];
    const like = query ? " ESCAPE '\\'" : '';
    const total = Number(db.prepare(`SELECT COUNT(*) AS total FROM users ${where}${like}`).get(...args).total);
    const items = db.prepare(`
        SELECT id, email, role, points, disabled, created_at AS createdAt, last_login_at AS lastLoginAt
        FROM users ${where}${like} ORDER BY id DESC LIMIT ? OFFSET ?
    `).all(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE).map(row => ({ ...row, disabled: Boolean(row.disabled) }));
    return { items, total, page, pageSize: PAGE_SIZE };
}

function listLedger(db, params) {
    const userId = Number(params.get('userId')) || 0;
    const page = Math.max(1, Number(params.get('page')) || 1);
    const where = userId ? 'WHERE l.user_id = ?' : '';
    const args = userId ? [userId] : [];
    const total = Number(db.prepare(`SELECT COUNT(*) AS total FROM point_ledger l ${where}`).get(...args).total);
    const items = db.prepare(`
        SELECT l.id, l.type, l.points, l.balance_after AS balanceAfter, l.note, l.created_at AS createdAt, u.email
        FROM point_ledger l JOIN users u ON u.id = l.user_id ${where}
        ORDER BY l.id DESC LIMIT ? OFFSET ?
    `).all(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE).map(row => ({ ...row }));
    return { items, total, page, pageSize: PAGE_SIZE };
}

function badRequest(message) {
    return httpError({ status: 400, code: 'BAD_REQUEST', message });
}

function analyticsSummary(db, metrics) {
    const rows = db.prepare(`
        SELECT day, event, path, count
        FROM analytics_daily
        ORDER BY day DESC, count DESC
        LIMIT 200
    `).all().map(row => ({ ...row }));
    const dailyTotals = db.prepare(`
        SELECT day,
            SUM(CASE WHEN event = 'pageview' THEN count ELSE 0 END) AS pageviews,
            SUM(CASE WHEN event = 'open_share' THEN count ELSE 0 END) AS shares
        FROM analytics_daily
        GROUP BY day
        ORDER BY day DESC
        LIMIT 14
    `).all().map(row => ({ ...row }));
    return { items: rows, dailyTotals, metrics: metrics ? metrics.summary(14) : { today: {}, daily: [] } };
}

module.exports = { createAdminRoutes };
