'use strict';

const Core = require('../../planner-core.js');
const { amapText, parseLocation } = require('./amap-client.cjs');

const CACHE_TTL_MS = 30 * 60_000;
const CACHE_LIMIT = 200;
const DEFAULT_RADIUS_M = 1200;
const MAX_RADIUS_M = 5000;
const FOOD_TYPES = '050000'; // 高德餐饮服务大类

// 顺路找吃的：直接查高德周边餐饮 POI，零模型成本
function createNearbyFood({ amap }) {
    const cache = new Map();

    async function search({ lat, lng, radius = DEFAULT_RADIUS_M, keywords = '', amapKey, signal }) {
        if (!Core.isValidCoordinate({ lat, lng })) throw new Error('坐标无效');
        const safeRadius = Math.max(200, Math.min(MAX_RADIUS_M, Math.round(Number(radius) || DEFAULT_RADIUS_M)));
        const kw = String(keywords || '').trim().slice(0, 30);
        const key = `${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}|${safeRadius}|${kw}`;
        const hit = readCache(cache, key);
        if (hit) return hit;

        const data = await amap.request('/v3/place/around', {
            location: `${Number(lng).toFixed(6)},${Number(lat).toFixed(6)}`,
            types: FOOD_TYPES,
            keywords: kw || undefined,
            radius: safeRadius,
            offset: 8,
            page: 1,
            sortrule: 'weight',
            extensions: 'all'
        }, { amapKey, signal });

        const pois = Array.isArray(data?.pois) ? data.pois : [];
        const items = pois.map(normalizeFoodPoi).filter(Boolean);
        // 优先排有评分的餐厅
        items.sort((a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0) || (a.distance || 9999) - (b.distance || 9999));
        writeCache(cache, key, items);
        return items;
    }

    return { search };
}

function normalizeFoodPoi(poi) {
    const name = amapText(poi?.name);
    const point = parseLocation(poi?.location);
    if (!name || !point) return null;
    const biz = poi.biz_ext && typeof poi.biz_ext === 'object' ? poi.biz_ext : {};
    const ratingNum = Number(biz.rating);
    const rating = Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum.toFixed(1).replace(/\.0$/, '') : '';
    const costNum = Number(biz.cost);
    const cost = Number.isFinite(costNum) && costNum > 0 ? Math.round(costNum) : null;
    const distNum = Number(poi.distance);
    const distance = Number.isFinite(distNum) && distNum >= 0 ? Math.round(distNum) : null;
    const photos = (Array.isArray(poi.photos) ? poi.photos : [])
        .map(p => ({ url: httpsUrl(p?.url), title: amapText(p?.title) }))
        .filter(p => p.url)
        .slice(0, 3);
    const tags = amapText(poi.tag).split(/[,，;；]/).map(t => t.trim()).filter(Boolean).slice(0, 4);
    const category = amapText(poi.type).split(/[;|]/).filter(Boolean).pop() || '美食餐厅';
    const address = [amapText(poi.adname), amapText(poi.address)].filter(Boolean).join(' · ');
    const openTime = amapText(biz.opentime2) || amapText(biz.open_time);
    const tel = amapText(poi.tel).split(';').filter(Boolean).slice(0, 2).join(' / ');
    const href = /^[A-Z0-9]{10}$/.test(amapText(poi.id))
        ? `https://www.amap.com/place/${amapText(poi.id)}`
        : `https://uri.amap.com/marker?position=${point.lng},${point.lat}&name=${encodeURIComponent(name)}`;
    return {
        name,
        lat: point.lat,
        lng: point.lng,
        rating,
        cost,
        distance,
        category,
        address,
        area: amapText(poi.business_area),
        city: amapText(poi.cityname),
        openTime,
        tel,
        tags,
        photos,
        href
    };
}

function httpsUrl(value) {
    try {
        const url = new URL(amapText(value));
        if (!['http:', 'https:'].includes(url.protocol)) return '';
        url.protocol = 'https:';
        return url.href;
    } catch {
        return '';
    }
}

function readCache(cache, key) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
        cache.delete(key);
        return null;
    }
    return entry.value;
}

function writeCache(cache, key, value) {
    if (cache.size >= CACHE_LIMIT) {
        const now = Date.now();
        for (const [k, v] of cache) {
            if (v.expiresAt <= now) cache.delete(k);
        }
        if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
    }
    cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

module.exports = { createNearbyFood };
