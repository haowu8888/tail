'use strict';

const { randomBytes, timingSafeEqual } = require('node:crypto');
const { httpError } = require('./http-errors.cjs');
const { sessionCookie } = require('./session.cjs');

const STATE_COOKIE = 'xj_oauth';
const STATE_TTL_SEC = 600;

// /auth/login → 跳到 Haowu 通行证登录；/auth/callback ← 通行证带授权码跳回，换用户、建本站会话
function createPassRoutes({ accounts, pass, config }) {
    return async function handle({ request, pathname }) {
        if (!pathname.startsWith('/auth/')) return null;
        if (!pass) throw httpError({ status: 404, code: 'NOT_FOUND', message: '页面不存在' });
        const url = new URL(request.url);
        const redirectUri = `${publicBase(request, config)}/auth/callback`;

        if (pathname === '/auth/login' && request.method === 'GET') {
            const back = safeReturn(url.searchParams.get('return'));
            const state = randomBytes(18).toString('base64url');
            const value = `${state}.${Buffer.from(back).toString('base64url')}`;
            return redirect(pass.authorizeUrl(redirectUri, state), [stateCookie(request, value, STATE_TTL_SEC)]);
        }

        if (pathname === '/auth/callback' && request.method === 'GET') {
            const [state, encodedBack = ''] = readCookie(request, STATE_COOKIE).split('.');
            const back = safeReturn(Buffer.from(encodedBack, 'base64url').toString());
            const clear = stateCookie(request, '', 0);
            if (!state || !sameString(state, url.searchParams.get('state') || '') || !url.searchParams.get('code')) {
                return redirect(withError(back, '登录已过期，请重新登录'), [clear]);
            }
            try {
                const { user, balance } = await pass.exchange(url.searchParams.get('code'), redirectUri);
                const { token } = await accounts.signInWithPass({ ...user, balance });
                return redirect(back, [clear, sessionCookie(request, token, accounts.SESSION_TTL_MS)]);
            } catch (error) {
                return redirect(withError(back, error.message), [clear]);
            }
        }
        throw httpError({ status: 404, code: 'NOT_FOUND', message: '页面不存在' });
    };
}

function publicBase(request, config) {
    const url = new URL(request.url);
    const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || url.protocol.replace(':', '');
    const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || request.headers.get('host') || url.host;
    const reqOrigin = `${proto}://${host}`;
    const allowed = Array.isArray(config.publicUrls) && config.publicUrls.length
        ? config.publicUrls
        : (config.publicUrl ? [config.publicUrl] : []);
    if (allowed.length) {
        return allowed.includes(reqOrigin) ? reqOrigin : allowed[0];
    }
    return reqOrigin;
}

// 只跳回本站路径
function safeReturn(value) {
    const path = String(value || '/');
    return path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/\\') ? path : '/';
}

function withError(back, message) {
    const url = new URL(back, 'http://x');
    url.searchParams.set('loginError', String(message).slice(0, 120));
    return url.pathname + url.search + url.hash;
}

function stateCookie(request, value, maxAgeSec) {
    const secure = new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
    return [`${STATE_COOKIE}=${value}`, 'Path=/auth', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`, secure ? 'Secure' : ''].filter(Boolean).join('; ');
}

function readCookie(request, name) {
    for (const part of (request.headers.get('cookie') || '').split(';')) {
        const index = part.indexOf('=');
        if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
    }
    return '';
}

function sameString(a, b) {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

function redirect(location, cookies) {
    const headers = new Headers({ location, 'cache-control': 'no-store' });
    for (const cookie of cookies) headers.append('set-cookie', cookie);
    return new Response(null, { status: 302, headers });
}

module.exports = { createPassRoutes };
