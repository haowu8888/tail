'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_PORT = 4174;
const DEFAULT_AI_TIMEOUT_MS = 180_000;

function loadConfig(env = process.env) {
    const merged = { ...readEnvFile(), ...env };
    // 模型接口、名称、API Key 和高德 Key 只来自后台管理页面的配置，忽略环境变量和 .env 里的 AI_API_* / AI_MODEL / AMAP_WEB_KEY
    return {
        port: Number(merged.PORT || DEFAULT_PORT),
        publicDir: merged.PUBLIC_DIR,
        dataDir: merged.DATA_DIR,
        databasePath: merged.DATABASE_PATH,
        // 反向代理后面部署时设为 1，按 X-Real-IP / X-Forwarded-For 识别客户端 IP
        trustProxy: ['1', 'true'].includes(String(merged.TRUST_PROXY || '').toLowerCase()),
        // Haowu 通行证：三项都配了就改用通行证登录和余额；PUBLIC_URL / PUBLIC_URLS 拼单点登录回调地址（逗号分隔可同时允许多个域名）
        publicUrl: parseOrigins(merged.PUBLIC_URL)[0] || '',
        publicUrls: parseOrigins(merged.PUBLIC_URL, merged.PUBLIC_URLS),
        passUrl: String(merged.PASS_URL || '').trim(),
        passClientId: String(merged.PASS_CLIENT_ID || '').trim(),
        passClientSecret: String(merged.PASS_CLIENT_SECRET || '').trim(),
        timeoutMs: Number(merged.AI_TIMEOUT_MS || DEFAULT_AI_TIMEOUT_MS),
        cacheTtlMs: Number(merged.CACHE_TTL_MS || 600_000),
        rateLimitMax: Number(merged.RATE_LIMIT_MAX || 30),
        rateLimitWindowMs: Number(merged.RATE_LIMIT_WINDOW_MS || 60_000),
        amapWebUrl: String(merged.AMAP_WEB_URL || 'https://restapi.amap.com/v3/place/text').trim(),
        xhsSearchApiUrl: String(merged.XHS_SEARCH_API_URL || '').trim(),
        xhsApiToken: String(merged.XHS_API_TOKEN || '').trim(),
        xhsSearchMethod: String(merged.XHS_SEARCH_METHOD || 'GET').trim().toUpperCase(),
        xhsQueryParam: String(merged.XHS_QUERY_PARAM || 'q').trim(),
        xhsTokenParam: String(merged.XHS_TOKEN_PARAM || '').trim(),
        dianpingSearchApiUrl: String(merged.DIANPING_SEARCH_API_URL || '').trim(),
        dianpingApiToken: String(merged.DIANPING_API_TOKEN || '').trim(),
        dianpingSearchMethod: String(merged.DIANPING_SEARCH_METHOD || 'GET').trim().toUpperCase(),
        dianpingQueryParam: String(merged.DIANPING_QUERY_PARAM || 'q').trim(),
        dianpingTokenParam: String(merged.DIANPING_TOKEN_PARAM || '').trim(),
        sourceTimeoutMs: Number(merged.SOURCE_TIMEOUT_MS || 8_000),
        analyticsScriptUrl: String(merged.ANALYTICS_SCRIPT_URL || '').trim(),
        analyticsWebsiteId: String(merged.ANALYTICS_WEBSITE_ID || '').trim(),
        baiduTongjiId: String(merged.BAIDU_TONGJI_ID || '').trim()
    };
}

function parseOrigins(...values) {
    const origins = [];
    for (const raw of values) {
        for (const item of String(raw || '').split(',')) {
            const cleaned = item.trim().replace(/\/+$/, '');
            if (cleaned && !origins.includes(cleaned)) origins.push(cleaned);
        }
    }
    return origins;
}

function readEnvFile() {
    const file = path.resolve(process.cwd(), '.env');
    if (!fs.existsSync(file)) return {};
    return Object.fromEntries(fs.readFileSync(file, 'utf8').split(/\r?\n/).map(parseEnvLine).filter(Boolean));
}

function parseEnvLine(line) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) return null;
    const [key, ...rest] = trimmed.split('=');
    return [key.trim(), rest.join('=').trim().replace(/^['"]|['"]$/g, '')];
}

module.exports = { loadConfig };
