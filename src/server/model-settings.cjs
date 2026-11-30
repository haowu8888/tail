'use strict';

const { httpError } = require('./http-errors.cjs');

function validateModelSettings(value) {
    if (value === undefined) return undefined;
    const connection = validateModelConnection(value);
    const model = requiredString(value?.model, '模型名称');
    return { ...connection, model };
}

function validateModelConnection(value) {
    const apiUrl = requiredString(value?.apiUrl, '接口地址');
    const apiKey = requiredString(value?.apiKey, 'API Key');
    let url;
    try { url = new URL(apiUrl); } catch { throw invalid('接口地址不是有效 URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw invalid('接口地址必须使用 HTTP/HTTPS，不能包含用户名或密码');
    }
    if (/[\r\n]/.test(apiKey)) throw invalid('API Key 不能包含换行');
    return { apiUrl: url.href, apiKey };
}

// 高德 Web 服务 Key 可选；为空表示不查询高德
function validateSourceSettings(value) {
    const amapKey = typeof value?.amapKey === 'string' ? value.amapKey.trim() : '';
    if (!amapKey) return undefined;
    if (!/^[A-Za-z0-9]{8,64}$/.test(amapKey)) throw invalid('高德 Key 只能包含字母和数字');
    return { amapKey };
}

function requiredString(value, label) {
    if (typeof value !== 'string' || !value.trim()) throw invalid(`${label}不能为空`);
    return value.trim();
}

function invalid(message) {
    return httpError({ status: 400, code: 'BAD_REQUEST', message });
}

function createConfiguredProvider({ provider, providerFactory, config }) {
    return {
        completeJSON(prompt, temperature, options = {}) {
            const selected = options.modelConfig
                ? providerFactory({ ...config, ...options.modelConfig }) : provider;
            return selected.completeJSON(prompt, temperature, { signal: options.signal });
        }
    };
}

module.exports = { validateModelSettings, validateModelConnection, validateSourceSettings, createConfiguredProvider };
