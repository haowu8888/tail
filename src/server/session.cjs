'use strict';

const { httpError } = require('./http-errors.cjs');

const SESSION_COOKIE = 'xj_session';

function readSessionToken(request) {
    const header = request.headers.get('cookie') || '';
    for (const part of header.split(';')) {
        const index = part.indexOf('=');
        if (index > 0 && part.slice(0, index).trim() === SESSION_COOKIE) {
            try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return ''; }
        }
    }
    return '';
}

// 反向代理后面用 X-Forwarded-Proto 判断是否 https
function isSecure(request) {
    return new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
}

function sessionCookie(request, token, maxAgeMs) {
    const parts = [`${SESSION_COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.floor(maxAgeMs / 1000)}`];
    if (isSecure(request)) parts.push('Secure');
    return parts.join('; ');
}

function clearedCookie(request) {
    return sessionCookie(request, '', 0);
}

// 只在请求来自本机或内网（即反向代理）时才信任它转发的客户端 IP
function clientIp(request, context, config) {
    const remote = context.remoteAddress || 'local';
    if (!config.trustProxy || !isPrivateAddress(remote)) return remote;
    const forwarded = request.headers.get('x-real-ip') || (request.headers.get('x-forwarded-for') || '').split(',').pop();
    return String(forwarded || '').trim() || remote;
}

function isPrivateAddress(address) {
    const ip = String(address).replace(/^::ffff:/, '');
    return ip === '::1' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || /^f[cd]/i.test(ip);
}

// 跨站来的写请求直接拒绝（Cookie 已是 SameSite=Lax，这里再挡一层）
function assertSameOrigin(request) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
    const origin = request.headers.get('origin');
    if (!origin) return;
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || new URL(request.url).host;
    let originHost;
    try { originHost = new URL(origin).host; } catch { originHost = ''; }
    if (originHost !== host) throw httpError({ status: 403, code: 'FORBIDDEN', message: '跨站请求被拒绝' });
}

function createAttemptLimiter({ max, windowMs, message }) {
    const buckets = new Map();
    return key => {
        const now = Date.now();
        if (buckets.size > 1000) for (const [name, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(name);
        const bucket = buckets.get(key);
        if (!bucket || bucket.resetAt <= now) {
            buckets.set(key, { count: 1, resetAt: now + windowMs });
            return;
        }
        bucket.count += 1;
        if (bucket.count > max) throw httpError({ status: 429, code: 'RATE_LIMITED', message });
    };
}

module.exports = { readSessionToken, sessionCookie, clearedCookie, clientIp, assertSameOrigin, createAttemptLimiter };
