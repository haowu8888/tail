'use strict';

const Core = require('../../planner-core.js');
const { createAmapClient, fetchJson, amapText, parseLocation } = require('./amap-client.cjs');

const AMAP_MARKER_URL = 'https://uri.amap.com/marker';
const AMAP_PHOTO_LIMIT = 4;
const AMAP_TAG_LIMIT = 8;
// 高德找到的位置离 AI 坐标不超过这个距离才采用，避免同名景点串到别的城市
const LOCATION_MATCH_KM = 50;
const POI_CACHE_TTL_MS = 60 * 60_000;
const POI_CACHE_LIMIT = 500;

function createSourceEnricher(config, fetchImpl = globalThis.fetch, amap = createAmapClient(config, fetchImpl)) {
    const poiCache = new Map();

    async function enrichTrip(trip, options = {}) {
        const spots = await Promise.all(trip.spots.map(spot => enrichSpot(spot, trip.dest, options)));
        return { ...trip, spots };
    }

    async function enrichSpot(spot, dest, options) {
        const query = [spot.name, dest].filter(Boolean).join(' ');
        const sources = await Promise.all([
            lookupAmapSource(spot.name, dest, options),
            lookupJsonSource(query, buildXhsConfig(), options),
            lookupJsonSource(query, buildDianpingConfig(), options)
        ]);
        return { ...spot, ...amapLocation(spot, sources[0].location), sources: sources.map(({ location, ...source }) => source) };
    }

    // 高德坐标比 AI 给的准，路线和地图都用它；离得太远多半是同名的别处景点，不采用
    function amapLocation(spot, location) {
        if (!location) return {};
        const valid = Core.isValidCoordinate(spot);
        if (valid && Core.distanceKm(spot, location) > LOCATION_MATCH_KM) return {};
        return { lat: location.lat, lng: location.lng, located: 'amap' };
    }

    function buildXhsConfig() {
        return {
            id: 'xiaohongshu',
            label: 'Xiaohongshu',
            apiUrl: config.xhsSearchApiUrl,
            token: config.xhsApiToken,
            method: config.xhsSearchMethod,
            queryParam: config.xhsQueryParam,
            tokenParam: config.xhsTokenParam
        };
    }

    function buildDianpingConfig() {
        return {
            id: 'dianping',
            label: 'Dianping',
            apiUrl: config.dianpingSearchApiUrl,
            token: config.dianpingApiToken,
            method: config.dianpingSearchMethod,
            queryParam: config.dianpingQueryParam,
            tokenParam: config.dianpingTokenParam
        };
    }

    async function lookupAmapSource(name, dest, options) {
        const query = String(name || '').trim();
        if (!options.amapKey) return unconfiguredSource('amap', 'Amap', query, '未在页面填写高德 Key');

        try {
            let poi = null;
            const keywordsList = amapKeywords(query);
            for (const keywords of keywordsList) {
                poi = await searchAmapPoi(keywords, dest, options, Boolean(dest));
                if (poi) break;
            }
            // 城市边界景区在 citylimit=true 下全为空时，放宽城市限制再查一次最精准的关键词
            if (!poi && dest && keywordsList.length) {
                poi = await searchAmapPoi(keywordsList[keywordsList.length - 1], dest, options, false);
            }
            if (!poi) return emptySource('amap', 'Amap', query);

            const detail = buildAmapDetail(poi);
            const summaryParts = [detail.rating ? `评分 ${detail.rating}` : '', detail.cost ? `人均 ¥${detail.cost}` : '', detail.address, detail.category];
            return {
                ...sourceResult('amap', 'Amap', query, {
                    name: detail.name,
                    rating: detail.rating,
                    cost: detail.cost,
                    href: buildAmapMarkerUrl(poi),
                    summary: summaryParts.filter(Boolean).join(' · ') || 'POI matched'
                }),
                detail,
                location: parseLocation(poi.location)
            };
        } catch (err) {
            options.signal?.throwIfAborted();
            return errorSource('amap', 'Amap', query, err);
        }
    }

    async function searchAmapPoi(keywords, dest, options, citylimit = false) {
        const cacheKey = `${dest || ''}|${citylimit ? '1' : '0'}|${keywords}`;
        const cached = poiCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) return cached.poi;
        const params = { keywords, city: dest, offset: 1, page: 1, extensions: 'all', ...(citylimit ? { citylimit: 'true' } : {}) };
        const data = await amap.request(amap.poiUrl, params, options);
        const poi = Array.isArray(data.pois) ? data.pois[0] || null : null;
        if (poi) {
            if (poiCache.size >= POI_CACHE_LIMIT) poiCache.delete(poiCache.keys().next().value);
            poiCache.set(cacheKey, { poi, expiresAt: Date.now() + POI_CACHE_TTL_MS });
        }
        return poi;
    }

    async function lookupJsonSource(query, source, options) {
        if (!source.apiUrl) return unconfiguredSource(source.id, source.label, query, `${source.label} API url is not configured`);

        try {
            const request = buildSourceRequest(source, query);
            const data = await fetchJson(request.url, request.options, { fetchImpl, config, signal: options.signal });
            const item = normalizeExternalItem(data);
            if (!item) return emptySource(source.id, source.label, query);
            return sourceResult(source.id, source.label, query, item);
        } catch (err) {
            options.signal?.throwIfAborted();
            return errorSource(source.id, source.label, query, err);
        }
    }

    return { enrichTrip };
}

function buildSourceRequest(source, query) {
    const method = source.method === 'POST' ? 'POST' : 'GET';
    const url = new URL(source.apiUrl);
    const headers = {};
    const body = {};

    if (source.token && source.tokenParam) {
        if (method === 'GET') url.searchParams.set(source.tokenParam, source.token);
        if (method === 'POST') body[source.tokenParam] = source.token;
    } else if (source.token) {
        headers.authorization = `Bearer ${source.token}`;
    }

    if (method === 'GET') {
        url.searchParams.set(source.queryParam || 'q', query);
        return { url, options: { method, headers } };
    }

    body[source.queryParam || 'q'] = query;
    headers['content-type'] = 'application/json';
    return { url, options: { method, headers, body: JSON.stringify(body) } };
}

// AI 常把景区和景点连写成「西湖风景名胜区·断桥残雪」，整名搜不到时再分别搜各段
function amapKeywords(name) {
    const parts = name.split(/[·・•|｜]/).map(part => part.trim()).filter(Boolean);
    return [...new Set([name, ...parts.reverse()])].filter(Boolean).slice(0, 3);
}

function buildAmapDetail(poi) {
    const biz = poi.biz_ext && typeof poi.biz_ext === 'object' ? poi.biz_ext : {};
    const tags = amapText(poi.tag).split(/[,，;；]/).map(tag => tag.trim()).filter(Boolean);
    const photos = (Array.isArray(poi.photos) ? poi.photos : [])
        .map(photo => ({ url: amapPhotoUrl(photo?.url), title: amapText(photo?.title) }))
        .filter(photo => photo.url)
        .slice(0, AMAP_PHOTO_LIMIT);
    return {
        name: amapText(poi.name),
        rating: normalizeRating(biz.rating),
        cost: normalizeCost(biz.cost),
        openTime: amapText(biz.opentime2) || amapText(biz.open_time),
        tel: amapText(poi.tel).split(';').filter(Boolean).slice(0, 2).join(' / '),
        address: [amapText(poi.adname), amapText(poi.address)].filter(Boolean).join(' · '),
        area: amapText(poi.business_area),
        city: amapText(poi.cityname),
        category: amapText(poi.keytag) || amapText(poi.type).split(/[;|]/).filter(Boolean).pop() || '',
        tags: [...new Set(tags)].slice(0, AMAP_TAG_LIMIT),
        photos
    };
}

// 高德图片默认是 http 链接，改用 https，避免页面部署到 https 后被浏览器拦截
function amapPhotoUrl(value) {
    try {
        const url = new URL(amapText(value));
        if (!['http:', 'https:'].includes(url.protocol)) return '';
        url.protocol = 'https:';
        return url.href;
    } catch {
        return '';
    }
}

// location 为 "经度,纬度"
function buildAmapMarkerUrl(poi) {
    // 有 POI ID 时跳到高德景点页，信息比标点页完整
    if (/^[A-Z0-9]{10}$/.test(amapText(poi.id))) return `https://www.amap.com/place/${poi.id}`;
    const location = typeof poi.location === 'string' ? poi.location : '';
    if (!/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(location)) return 'https://www.amap.com/';
    const url = new URL(AMAP_MARKER_URL);
    url.searchParams.set('position', location);
    url.searchParams.set('name', String(poi.name || '').trim());
    return url.href;
}

function normalizeExternalItem(data) {
    const item = Array.isArray(data?.items) ? data.items[0] : data?.item || data?.data?.items?.[0] || data?.data?.[0];
    if (!item) return null;
    return {
        name: String(item.name || item.title || item.shopName || '').trim(),
        rating: normalizeRating(item.rating || item.score || item.star),
        href: item.href || item.url || item.link,
        summary: item.summary || item.desc || item.description || item.title
    };
}

function sourceResult(id, label, query, item) {
    if (item.href && !['http:', 'https:'].includes(new URL(item.href).protocol)) {
        throw new TypeError('来源链接必须使用 HTTP 或 HTTPS');
    }
    return {
        id,
        label,
        status: 'ok',
        query,
        name: item.name,
        rating: item.rating || '',
        cost: item.cost || '',
        href: item.href || '',
        summary: item.summary || item.name || 'matched'
    };
}

function normalizeCost(value) {
    const cost = Number(value);
    return Number.isFinite(cost) && cost > 0 ? String(Math.round(cost)) : '';
}

function unconfiguredSource(id, label, query, summary) {
    return { id, label, status: 'unconfigured', query, summary, href: '' };
}

function emptySource(id, label, query) {
    return { id, label, status: 'empty', query, summary: 'No result', href: '' };
}

function errorSource(id, label, query, err) {
    return { id, label, status: 'error', query, summary: err.message, href: '' };
}

function normalizeRating(value) {
    const rating = Number(value);
    return Number.isFinite(rating) && rating > 0 ? rating.toFixed(1).replace(/\.0$/, '') : '';
}

module.exports = { createSourceEnricher };
