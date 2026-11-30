'use strict';

const { amapText } = require('./amap-client.cjs');

const WEATHER_TTL_MS = 30 * 60_000;
const DAY_MS = 86_400_000;

// 高德天气预报：今天起 4 天；目的地先用地理编码换成行政区编码
function createWeather({ amap }) {
    const cache = new Map();
    const codes = new Map();

    async function lookup({ dest, adcode, amapKey, signal }) {
        const options = { amapKey, signal };
        const code = adcode || await resolveAdcode(dest, options);
        const cached = cache.get(code);
        if (cached && cached.expiresAt > Date.now()) return cached.value;
        const data = await amap.request('/v3/weather/weatherInfo', { city: code, extensions: 'all' }, options);
        const forecast = data.forecasts?.[0];
        const value = {
            adcode: code,
            city: amapText(forecast?.city),
            casts: (Array.isArray(forecast?.casts) ? forecast.casts : []).map(cast => ({
                date: amapText(cast.date),
                day: amapText(cast.dayweather),
                night: amapText(cast.nightweather),
                high: amapText(cast.daytemp),
                low: amapText(cast.nighttemp)
            })).filter(cast => cast.date)
        };
        cache.set(code, { value, expiresAt: Date.now() + WEATHER_TTL_MS });
        return value;
    }

    async function resolveAdcode(dest, options) {
        if (codes.has(dest)) return codes.get(dest);
        const data = await amap.request('/v3/geocode/geo', { address: dest }, options);
        const code = amapText(data.geocodes?.[0]?.adcode);
        if (!code) throw new Error(`高德找不到“${dest}”的位置`);
        codes.set(dest, code);
        return code;
    }

    return { lookup };
}

// 把预报对到行程第几天：["第1天 小雨 8~14℃", ...]，超出预报范围的日子不写
function weatherLines(weather, startDate, days) {
    if (!weather?.casts?.length || !startDate) return [];
    const start = Date.parse(`${startDate}T00:00:00Z`);
    return weather.casts.map(cast => {
        const index = Math.round((Date.parse(`${cast.date}T00:00:00Z`) - start) / DAY_MS);
        if (!(index >= 0 && index < days)) return '';
        const text = cast.day === cast.night || !cast.night ? cast.day : `${cast.day}转${cast.night}`;
        return `第${index + 1}天 ${text} ${cast.low}~${cast.high}℃`;
    }).filter(Boolean);
}

module.exports = { createWeather, weatherLines };
