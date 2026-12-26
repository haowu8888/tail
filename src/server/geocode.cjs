'use strict';

const Core = require('../../planner-core.js');
const { amapText, parseLocation } = require('./amap-client.cjs');

const GEOCODE_TTL_MS = 15 * 60_000;
const EARTH_A = 6378245.0;
const EARTH_EE = 0.00669342162296594323;

// 浏览器定位返回 WGS-84，高德地图和路径规划使用 GCJ-02；中国大陆以外不偏移
function outOfChina(lat, lng) {
    return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x, y) {
    let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin(y / 3.0 * Math.PI)) * 2.0 / 3.0;
    ret += (160.0 * Math.sin(y / 12.0 * Math.PI) + 320.0 * Math.sin(y * Math.PI / 30.0)) * 2.0 / 3.0;
    return ret;
}

function transformLng(x, y) {
    let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin(x / 3.0 * Math.PI)) * 2.0 / 3.0;
    ret += (150.0 * Math.sin(x / 12.0 * Math.PI) + 300.0 * Math.sin(x / 30.0 * Math.PI)) * 2.0 / 3.0;
    return ret;
}

function wgs84ToGcj02(lat, lng) {
    const numLat = Number(lat);
    const numLng = Number(lng);
    if (!Core.isValidCoordinate({ lat: numLat, lng: numLng })) return { lat: numLat, lng: numLng };
    if (outOfChina(numLat, numLng)) return { lat: roundCoord(numLat), lng: roundCoord(numLng) };
    let dLat = transformLat(numLng - 105.0, numLat - 35.0);
    let dLng = transformLng(numLng - 105.0, numLat - 35.0);
    const radLat = numLat / 180.0 * Math.PI;
    let magic = Math.sin(radLat);
    magic = 1 - EARTH_EE * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / ((EARTH_A * (1 - EARTH_EE)) / (magic * sqrtMagic) * Math.PI);
    dLng = (dLng * 180.0) / (EARTH_A / sqrtMagic * Math.cos(radLat) * Math.PI);
    return { lat: roundCoord(numLat + dLat), lng: roundCoord(numLng + dLng) };
}

function roundCoord(value) {
    return Math.round(value * 1e6) / 1e6;
}

function createGeocode({ amap }) {
    const reverseCache = new Map();
    const forwardCache = new Map();

    async function reverse({ lat, lng, coordType = 'wgs84', amapKey, signal }) {
        const point = coordType === 'gcj02'
            ? { lat: roundCoord(Number(lat)), lng: roundCoord(Number(lng)) }
            : wgs84ToGcj02(lat, lng);
        if (!Core.isValidCoordinate(point)) throw new Error('坐标无效');
        const cacheKey = `${point.lat.toFixed(4)},${point.lng.toFixed(4)}`;
        const cached = readCache(reverseCache, cacheKey);
        if (cached) return { ...cached, lat: point.lat, lng: point.lng };
        const data = await amap.request('/v3/geocode/regeo', {
            location: `${point.lng.toFixed(6)},${point.lat.toFixed(6)}`,
            extensions: 'base',
            radius: 1000
        }, { amapKey, signal });
        const regeo = data.regeocode || {};
        const comp = regeo.addressComponent || {};
        const province = amapText(comp.province);
        // 直辖市的高德 city 字段返回 []，需要回退到 province
        const city = amapText(comp.city) || province;
        const district = amapText(comp.district);
        const township = amapText(comp.township);
        const street = amapText(comp.streetNumber?.street);
        const adcode = amapText(comp.adcode);
        const address = amapText(regeo.formatted_address);
        const localPart = [district, street || township].filter(Boolean).join('');
        const name = formatLocationName({ city, localPart, address });
        if (!name && !city && !address) throw new Error('高德未能解析当前位置');
        const value = {
            lat: point.lat,
            lng: point.lng,
            coordType: 'gcj02',
            city,
            district,
            adcode,
            address,
            name: name || city || address
        };
        writeCache(reverseCache, cacheKey, value);
        return value;
    }

    // 手动输入地点名时先查地理编码，查不到再按 POI 关键词查（支持地标/商圈）
    async function forward({ address, amapKey, signal }) {
        const query = String(address || '').trim();
        if (!query) return null;
        const cached = readCache(forwardCache, query);
        if (cached) return cached;
        const options = { amapKey, signal };
        const geoData = await amap.request('/v3/geocode/geo', { address: query }, options).catch(err => {
            signal?.throwIfAborted();
            return null;
        });
        const geo = geoData?.geocodes?.[0];
        const geoPoint = parseLocation(geo?.location);
        if (geoPoint) {
            const province = amapText(geo.province);
            const city = amapText(geo.city) || province;
            const district = amapText(geo.district);
            const value = {
                lat: roundCoord(geoPoint.lat),
                lng: roundCoord(geoPoint.lng),
                coordType: 'gcj02',
                city,
                district,
                adcode: amapText(geo.adcode),
                address: amapText(geo.formatted_address) || query,
                name: query
            };
            writeCache(forwardCache, query, value);
            return value;
        }
        const poiData = await amap.request(amap.poiUrl, { keywords: query, offset: 1, page: 1 }, options).catch(err => {
            signal?.throwIfAborted();
            return null;
        });
        const poi = Array.isArray(poiData?.pois) ? poiData.pois[0] : null;
        const poiPoint = parseLocation(poi?.location);
        if (!poiPoint) return null;
        const city = amapText(poi.cityname) || amapText(poi.pname);
        const district = amapText(poi.adname);
        const value = {
            lat: roundCoord(poiPoint.lat),
            lng: roundCoord(poiPoint.lng),
            coordType: 'gcj02',
            city,
            district,
            adcode: amapText(poi.adcode),
            address: [city, district, amapText(poi.address), amapText(poi.name)].filter(Boolean).join(''),
            name: amapText(poi.name) || query
        };
        writeCache(forwardCache, query, value);
        return value;
    }

    return { reverse, forward };
}

function formatLocationName({ city, localPart, address }) {
    if (city && localPart) return localPart.startsWith(city) ? localPart : `${city} · ${localPart}`;
    return localPart || city || address;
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
    if (cache.size > 200) {
        const now = Date.now();
        for (const [entryKey, entry] of cache) {
            if (entry.expiresAt <= now) cache.delete(entryKey);
        }
    }
    cache.set(key, { value, expiresAt: Date.now() + GEOCODE_TTL_MS });
}

module.exports = { createGeocode, wgs84ToGcj02, outOfChina };
