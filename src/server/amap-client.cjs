'use strict';

const AMAP_API_BASE = 'https://restapi.amap.com';
const AMAP_POI_PATH = '/v3/place/text';
const DEFAULT_SOURCE_TIMEOUT_MS = 8000;
// 个人 Key 的 QPS 很低，所有高德请求（景点、路线、天气）共用一个队列，限流时等一会儿重试
const DEFAULT_AMAP_INTERVAL_MS = 350;
const AMAP_RETRY_DELAY_MS = 1100;
const AMAP_MAX_RETRIES = 2;
const AMAP_QPS_CODES = new Set(['10004', '10019', '10020', '10021']);

const AMAP_ERROR_HINTS = {
    10001: 'Key 不正确或已过期',
    10003: '今日调用量已用完',
    10004: '调用太频繁，请稍后再试',
    10005: '当前 IP 不在 Key 的白名单里',
    10007: 'Key 开启了数字签名，本项目不支持，请在高德控制台关闭',
    10019: '调用太频繁，请稍后再试',
    10020: '调用太频繁，请稍后再试',
    10021: '调用太频繁，请稍后再试',
    10009: 'Key 的服务平台不是“Web服务”，请换用 Web服务 类型的 Key',
    10044: '今日调用量已用完'
};

function createAmapClient(config = {}, fetchImpl = globalThis.fetch, { metrics = null } = {}) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch is required');
    const intervalMs = Number(config.amapIntervalMs ?? DEFAULT_AMAP_INTERVAL_MS);
    const base = amapApiBase(config.amapWebUrl);
    let queue = Promise.resolve();

    function schedule(task) {
        const run = queue.then(task);
        queue = run.catch(() => {}).then(() => wait(intervalMs));
        return run;
    }

    // path 以 / 开头时拼在接口根地址后，否则当作完整地址（景点搜索沿用 AMAP_WEB_URL）
    async function request(path, params, options, attempt = 0) {
        const started = Date.now();
        let data;
        try {
            data = await schedule(() => {
                options.signal?.throwIfAborted();
                const url = new URL(path.startsWith('/') ? base + path : path);
                Object.entries(params).forEach(([key, value]) => {
                    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, value);
                });
                url.searchParams.set('key', options.amapKey);
                return fetchJson(url, {}, { fetchImpl, config, signal: options.signal });
            });
        } catch (error) {
            if (!options.signal?.aborted) metrics?.record({ service: 'amap', ok: false, ms: Date.now() - started });
            throw error;
        }
        if (String(data?.status) === '1') {
            metrics?.record({ service: 'amap', ok: true, ms: Date.now() - started });
            return data;
        }
        if (AMAP_QPS_CODES.has(String(data?.infocode)) && attempt < AMAP_MAX_RETRIES) {
            await wait(AMAP_RETRY_DELAY_MS * (attempt + 1), options.signal);
            return request(path, params, options, attempt + 1);
        }
        metrics?.record({ service: 'amap', ok: false, ms: Date.now() - started });
        // 高德出错时仍返回 HTTP 200，靠 status / infocode 区分
        throw new Error(describeAmapError(data));
    }

    return { request, poiUrl: config.amapWebUrl || base + AMAP_POI_PATH };
}

// AMAP_WEB_URL 是景点搜索地址，其他接口取同一根地址：https://restapi.amap.com/v3/place/text → https://restapi.amap.com
function amapApiBase(poiUrl) {
    if (!poiUrl) return AMAP_API_BASE;
    const url = new URL(poiUrl);
    const path = url.pathname.endsWith(AMAP_POI_PATH) ? url.pathname.slice(0, -AMAP_POI_PATH.length) : url.pathname;
    return url.origin + path.replace(/\/$/, '');
}

async function fetchJson(url, options, { fetchImpl, config, signal }) {
    const controller = new AbortController();
    const timeoutMs = Number(config.sourceTimeoutMs || DEFAULT_SOURCE_TIMEOUT_MS);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetchImpl(url, { ...options, signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal });
        if (!res.ok) throw new Error(`source request failed with HTTP ${res.status}`);
        return await res.json();
    } catch (err) {
        if (err.name === 'AbortError') throw new Error(`source request timed out after ${timeoutMs}ms`);
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

function describeAmapError(data) {
    const hint = AMAP_ERROR_HINTS[Number(data?.infocode)];
    const code = [data?.info, data?.infocode].filter(Boolean).join(' ');
    return `高德查询失败：${hint || '接口返回错误'}${code ? `（${code}）` : ''}`;
}

function wait(ms, signal) {
    if (!ms) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
}

// 高德 v3 空字段返回 []，这里统一转成字符串
function amapText(value) {
    return typeof value === 'string' ? value.trim() : '';
}

// "经度,纬度" → { lat, lng }
function parseLocation(value) {
    const match = amapText(value).match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
    return match ? { lng: Number(match[1]), lat: Number(match[2]) } : null;
}

module.exports = { createAmapClient, amapApiBase, fetchJson, wait, amapText, parseLocation };
