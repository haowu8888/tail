'use strict';

const { httpError, json } = require('./http-errors.cjs');
const { readSessionToken, sessionCookie, clearedCookie, clientIp, createAttemptLimiter } = require('./session.cjs');

const AUTH_WINDOW_MS = 15 * 60_000;

// /api/auth/* 和 /api/me/*：注册、登录、退出、当前用户、积分记录、兑换码、改密码
function createAccountRoutes({ accounts, redeem, config }) {
    const limitAuth = createAttemptLimiter({ max: 20, windowMs: AUTH_WINDOW_MS, message: '尝试太频繁，请 15 分钟后再试' });
    const limitRedeem = createAttemptLimiter({ max: 10, windowMs: AUTH_WINDOW_MS, message: '兑换太频繁，请 15 分钟后再试' });

    function withSession(request, data, token) {
        const response = json(data);
        response.headers.set('set-cookie', token ? sessionCookie(request, token, accounts.SESSION_TTL_MS) : clearedCookie(request));
        return response;
    }

    return async function handle({ request, context, pathname, user, readJSON }) {
        const method = request.method;
        if (pathname === '/api/auth/me' && method === 'GET') {
            return json({ user: await accounts.withFreshBalance(user), needsAdmin: !accounts.passEnabled && !user && !accounts.hasAdmin() });
        }
        if (pathname === '/api/auth/register' && method === 'POST') {
            limitAuth(`register:${clientIp(request, context, config)}`);
            const { user: created, token } = await accounts.register(await readJSON(request));
            return withSession(request, { user: created }, token);
        }
        if (pathname === '/api/auth/login' && method === 'POST') {
            const raw = await readJSON(request);
            limitAuth(`login:${clientIp(request, context, config)}`);
            const { user: signedIn, token } = await accounts.login(raw);
            return withSession(request, { user: signedIn }, token);
        }
        if (pathname === '/api/auth/logout' && method === 'POST') {
            accounts.logout(readSessionToken(request));
            return withSession(request, { ok: true }, '');
        }
        if (!pathname.startsWith('/api/me/')) return null;
        if (!user) throw unauthorized();
        if (pathname === '/api/me/ledger' && method === 'GET') return json({ items: await accounts.ledger(user.id) });
        if (pathname === '/api/me/redeem' && method === 'POST') {
            limitRedeem(`redeem:${user.id}`);
            return json(await redeem.redeem(user, await readJSON(request)));
        }
        if (pathname === '/api/me/password' && method === 'POST') {
            const raw = await readJSON(request);
            limitAuth(`password:${user.id}`);
            await accounts.changePassword(user.id, { ...raw, keepToken: readSessionToken(request) });
            return json({ ok: true });
        }
        return null;
    };
}

function unauthorized() {
    return httpError({ status: 401, code: 'UNAUTHORIZED', message: '请先登录' });
}

module.exports = { createAccountRoutes, unauthorized };
