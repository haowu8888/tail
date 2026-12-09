'use strict';

const { httpError } = require('./http-errors.cjs');

const TIMEOUT_MS = 10_000;

// Haowu 通行证服务端接口：单点登录换用户、余额扣费/退回/赠送、流水、迁移老用户。
// 认证用 HTTP Basic（应用 ID + 密钥），密钥只在服务端
function createPassClient({ url, clientId, clientSecret, fetchImpl = globalThis.fetch }) {
    const base = String(url).replace(/\/+$/, '');
    const auth = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;

    async function call(method, path, body) {
        let response;
        try {
            response = await fetchImpl(base + path, {
                method,
                headers: { authorization: auth, 'content-type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: AbortSignal.timeout(TIMEOUT_MS)
            });
        } catch (error) {
            throw httpError({ status: 502, code: 'PASS_UNAVAILABLE', message: `连不上 Haowu 通行证，请稍后再试（${error.message}）` });
        }
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const remote = data.error || {};
            // 余额不足等业务错误原样带回，让调用方转成自己的提示
            throw Object.assign(httpError({ status: response.status >= 500 ? 502 : response.status, code: remote.code || 'PASS_ERROR', message: remote.message || `通行证返回 ${response.status}` }), { remote });
        }
        return data;
    }

    return {
        url: base,
        clientId,

        authorizeUrl(redirectUri, state) {
            const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state });
            return `${base}/oauth/authorize?${query}`;
        },

        exchange: (code, redirectUri) => call('POST', '/oauth/token', { code, redirect_uri: redirectUri }),
        getUser: passUserId => call('GET', `/api/apps/v1/users/${passUserId}`),
        consume: (passUserId, amount, idemKey, note) => call('POST', '/api/apps/v1/wallet/consume', { userId: passUserId, amount, idemKey, note }),
        refund: (passUserId, idemKey, note) => call('POST', '/api/apps/v1/wallet/refund', { userId: passUserId, idemKey, note }),
        grant: (passUserId, amount, idemKey, note) => call('POST', '/api/apps/v1/wallet/grant', { userId: passUserId, amount, idemKey, note }),
        ledger: passUserId => call('GET', `/api/apps/v1/users/${passUserId}/ledger`),
        importUser: input => call('POST', '/api/apps/v1/users/import', input)
    };
}

module.exports = { createPassClient };
