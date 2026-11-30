'use strict';

const Core = require('../../planner-core.js');

const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_TEMPERATURE = 0.25;
const MAX_ERROR_BODY_LENGTH = 300;

class ProviderError extends Error {
    constructor(message, status = 502, details = {}) {
        super(message);
        this.name = 'ProviderError';
        this.status = status;
        this.details = details;
    }
}

function createProvider(config, fetchImpl = globalThis.fetch) {
    if (typeof fetchImpl !== 'function') throw new Error('当前 Node 版本缺少 fetch');
    return {
        completeJSON(prompt, temperature = DEFAULT_TEMPERATURE, options = {}) {
            if (!config.apiKey) throw new ProviderError('请在页面填写 API Key', 400);
            return requestCompletion({ config, fetchImpl, prompt, temperature, signal: options.signal });
        }
    };
}

async function requestCompletion({ config, fetchImpl, prompt, temperature, signal }) {
    const timeoutController = new AbortController();
    const timeoutMs = Number(config.timeoutMs || DEFAULT_TIMEOUT_MS);
    const timeout = setTimeout(() => timeoutController.abort(), timeoutMs);
    const requestSignal = signal
        ? AbortSignal.any([signal, timeoutController.signal])
        : timeoutController.signal;
    try {
        const response = await requestUpstream({
            fetchImpl,
            url: config.apiUrl,
            options: {
                method: 'POST',
                signal: requestSignal,
                headers: {
                    'content-type': 'application/json',
                    authorization: `Bearer ${config.apiKey}`
                },
                body: JSON.stringify({
                    model: config.model,
                    messages: [
                        { role: 'system', content: '只输出严格 JSON，不输出解释、Markdown 或额外字符。' },
                        { role: 'user', content: prompt }
                    ],
                    temperature
                })
            }
        });
        // 等待响应体读取完成后才清除超时，避免收到 headers 后永久挂起。
        return await readCompletion(response);
    } catch (error) {
        if (timeoutController.signal.aborted) {
            throw new ProviderError(`模型接口请求超时，已等待 ${timeoutMs}ms`, 504, { timeoutMs });
        }
        throw error;
    } finally {
        clearTimeout(timeout);
    }
}

async function requestUpstream({ fetchImpl, url, options }) {
    try {
        return await fetchImpl(url, options);
    } catch (error) {
        if (options.signal.aborted || !(error instanceof Error) || typeof error.cause?.code !== 'string') {
            throw error;
        }
        const reason = error.cause.code;
        const message = reason === 'ENOTFOUND'
            ? '模型接口连接失败：DNS 解析失败（ENOTFOUND）'
            : `模型接口连接失败（${reason}）`;
        const failure = new ProviderError(message, 502, { reason });
        failure.code = 'UPSTREAM_CONNECTION_FAILED';
        failure.cause = error;
        throw failure;
    }
}

async function readCompletion(response) {
    if (!response.ok) {
        const text = await response.text();
        throw new ProviderError(`模型接口返回 HTTP ${response.status}`, mapStatus(response.status), {
            upstreamStatus: response.status,
            body: text.slice(0, MAX_ERROR_BODY_LENGTH)
        });
    }
    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw new ProviderError('模型接口返回缺少 choices[0].message.content');
    return Core.forceExtractJSON(content);
}

function mapStatus(status) {
    if (status === 401 || status === 403) return 401;
    if (status === 429) return 429;
    return 502;
}

module.exports = { createProvider, ProviderError };
