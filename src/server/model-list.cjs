'use strict';

const { validateModelConnection } = require('./model-settings.cjs');
const { httpError } = require('./http-errors.cjs');
const DEFAULT_TIMEOUT_MS = 30_000;

function modelsUrl(apiUrl) {
    const url = new URL(apiUrl);
    const path = url.pathname.replace(/\/$/, '');
    if (!path.endsWith('/chat/completions')) {
        throw httpError({ status: 400, code: 'BAD_REQUEST', message: '请填写以 /chat/completions 结尾的完整接口地址' });
    }
    url.pathname = path.slice(0, -'/chat/completions'.length) + '/models';
    return url;
}

function createModelLister({ config, fetchImpl }) {
    return async function listModels(value, signal) {
        const connection = validateModelConnection(value);
        const timeout = AbortSignal.timeout(config.timeoutMs || DEFAULT_TIMEOUT_MS);
        const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
        try {
            const response = await fetchImpl(modelsUrl(connection.apiUrl), {
                headers: { authorization: `Bearer ${connection.apiKey}` }, signal: requestSignal
            });
            if (!response.ok) throw httpError({
                status: response.status === 401 || response.status === 403 ? 401 : 502,
                code: 'MODEL_LIST_FAILED', message: `获取模型失败：接口返回 HTTP ${response.status}`
            });
            return parseModels(await response.json());
        } catch (error) {
            if (timeout.aborted) throw httpError({ status: 504, code: 'MODEL_LIST_TIMEOUT', message: '获取模型列表超时' });
            throw error;
        }
    };
}

function parseModels(data) {
    if (!Array.isArray(data?.data) || data.data.some(item => typeof item?.id !== 'string' || !item.id.trim())) {
        throw httpError({ status: 502, code: 'INVALID_MODEL_LIST', message: '模型列表格式无效，接口需返回 data 数组及模型 id' });
    }
    const models = [...new Set(data.data.map(item => item.id.trim()))].sort();
    if (!models.length) throw httpError({ status: 502, code: 'EMPTY_MODEL_LIST', message: '接口返回了空模型列表' });
    return { models };
}

module.exports = { createModelLister, modelsUrl };
