import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { createProvider } = require('./src/server/provider.cjs');
const HOST = '127.0.0.1';
const REQUEST_TIMEOUT_MS = 150;
const TEST_TIMEOUT_MS = 5000;
const SUCCESS_STATUS = 200;
const GATEWAY_TIMEOUT_STATUS = 504;
const UNAUTHORIZED_STATUS = 401;
const RATE_LIMIT_STATUS = 429;
const BAD_GATEWAY_STATUS = 502;
const SERVICE_UNAVAILABLE_STATUS = 503;
const UPSTREAM_ERROR_STATUSES = [UNAUTHORIZED_STATUS, RATE_LIMIT_STATUS, SERVICE_UNAVAILABLE_STATUS];

async function startUpstream(context, handler) {
    const server = createServer(handler);
    server.listen(0, HOST);
    await once(server, 'listening');
    context.after(async () => {
        server.closeAllConnections();
        await new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
        });
    });
    return `http://${HOST}:${server.address().port}/chat/completions`;
}

function providerFor(apiUrl) {
    return createProvider({
        apiUrl,
        apiKey: 'test-provider-key',
        model: 'test-model',
        timeoutMs: REQUEST_TIMEOUT_MS
    });
}

async function assertBodyTimeout(context, status) {
    let headersSent = false;
    const apiUrl = await startUpstream(context, (_request, response) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.flushHeaders();
        response.write('{');
        headersSent = true;
    });
    const provider = providerFor(apiUrl);
    await assert.rejects(provider.completeJSON('Return a JSON array'), error => {
        assert.equal(headersSent, true);
        assert.equal(error.status, GATEWAY_TIMEOUT_STATUS);
        assert.equal(error.details.timeoutMs, REQUEST_TIMEOUT_MS);
        assert.match(error.message, /超时/);
        return true;
    });
}

test('provider timeout covers stalled success response body after headers', {
    timeout: TEST_TIMEOUT_MS
}, async context => {
    await assertBodyTimeout(context, SUCCESS_STATUS);
});

test('provider timeout covers stalled non-success response body after headers', {
    timeout: TEST_TIMEOUT_MS
}, async context => {
    await assertBodyTimeout(context, RATE_LIMIT_STATUS);
});

test('provider parses a complete JSON response from a real HTTP upstream', {
    timeout: TEST_TIMEOUT_MS
}, async context => {
    const expected = [{ name: '测试景点', lat: 29.5, lng: 106.5 }];
    const apiUrl = await startUpstream(context, (_request, response) => {
        response.writeHead(SUCCESS_STATUS, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
            choices: [{ message: { content: JSON.stringify(expected) } }]
        }));
    });
    const actual = await providerFor(apiUrl).completeJSON('Return a JSON array');
    assert.deepEqual(actual, expected);
});

for (const upstreamStatus of UPSTREAM_ERROR_STATUSES) {
    test(`provider preserves upstream error mapping for HTTP ${upstreamStatus}`, {
        timeout: TEST_TIMEOUT_MS
    }, async context => {
        const responseBody = JSON.stringify({ message: 'Upstream refused the request' });
        const apiUrl = await startUpstream(context, (_request, response) => {
            response.writeHead(upstreamStatus, { 'content-type': 'application/json' });
            response.end(responseBody);
        });
        await assert.rejects(providerFor(apiUrl).completeJSON('Return a JSON array'), error => {
            const expectedStatus = upstreamStatus === SERVICE_UNAVAILABLE_STATUS ? BAD_GATEWAY_STATUS : upstreamStatus;
            assert.equal(error.status, expectedStatus);
            assert.equal(error.details.upstreamStatus, upstreamStatus);
            assert.equal(error.details.body, responseBody);
            return true;
        });
    });
}

test('provider exposes DNS failure code and preserves the original cause chain', {
    timeout: TEST_TIMEOUT_MS
}, async () => {
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    const original = new TypeError('fetch failed', { cause });
    const provider = createProvider({
        apiUrl: 'https://not-requested.invalid/chat/completions',
        apiKey: 'test-provider-key',
        model: 'test-model',
        timeoutMs: REQUEST_TIMEOUT_MS
    }, async () => { throw original; });
    await assert.rejects(provider.completeJSON('Return a JSON array'), error => {
        assert.equal(error.status, BAD_GATEWAY_STATUS);
        assert.equal(error.code, 'UPSTREAM_CONNECTION_FAILED');
        assert.deepEqual(error.details, { reason: 'ENOTFOUND' });
        assert.match(error.message, /DNS 解析失败（ENOTFOUND）/);
        assert.equal(error.cause, original);
        assert.equal(error.cause.cause, cause);
        return true;
    });
});
