(function (root) {
    'use strict';

    const PERIODS = Object.freeze(['上午', '下午', '晚上']);
    const DEFAULT_TIMES = Object.freeze({ '上午': '09:00', '下午': '14:00', '晚上': '19:00' });
    const ALTERNATIVE_LIMIT = 3;
    const JSON_ERROR_PREVIEW_LENGTH = 80;
    const LATITUDE_LIMIT = 90;
    const LONGITUDE_LIMIT = 180;
    const EARTH_RADIUS_KM = 6371;
    const DISTANCE_PRECISION = 10;
    const LONG_JUMP_KM = 120;
    const HALF_CIRCLE_DEGREES = 180;
    const TIPS_TEXT_LENGTH = 60;
    const TIPS_ITEM_LIMIT = 4;
    const COST_LIMIT = 100000;
    const ORIGIN_NAME = '当前位置';
    const RADIUS_MIN_KM = 1;
    const RADIUS_MAX_KM = 100;

    function forceExtractJSON(rawValue) {
        const rawText = String(rawValue || '');
        const cleanText = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
        try {
            return JSON.parse(cleanText);
        } catch (firstError) {
            const objectStart = cleanText.indexOf('{');
            const arrayStart = cleanText.indexOf('[');
            const startsWithObject = objectStart !== -1 && (arrayStart === -1 || objectStart < arrayStart);
            const first = startsWithObject ? objectStart : arrayStart;
            const last = startsWithObject ? cleanText.lastIndexOf('}') : cleanText.lastIndexOf(']');
            if (first === -1 || last === -1 || last <= first) {
                throw new Error(`AI 没有返回可解析 JSON：${cleanText.slice(0, JSON_ERROR_PREVIEW_LENGTH)}`);
            }
            try {
                return JSON.parse(cleanText.slice(first, last + 1));
            } catch (secondError) {
                throw new Error(`AI JSON 破损：${secondError.message}`);
            }
        }
    }

    function normalizeDay(day) {
        const match = String(day || '').trim().match(/\d+/);
        if (match && Number(match[0]) > 0) return '第' + Number(match[0]) + '天';
        throw new TypeError('景点日期缺失或无效');
    }

    function normalizePeriod(period) {
        const text = String(period || '').trim();
        const matched = PERIODS.find(item => text.includes(item));
        if (matched) return matched;
        const english = { morning: '上午', afternoon: '下午', evening: '晚上' };
        if (english[text.toLowerCase()]) return english[text.toLowerCase()];
        throw new TypeError('景点时段缺失或无效');
    }

    function normalizeItinerary(rawSpots) {
        const spots = Array.isArray(rawSpots) ? rawSpots : rawSpots?.spots;
        if (!Array.isArray(spots)) {
            throw new Error('AI JSON 中没有找到行程数组');
        }
        return spots.map((spot, index) => {
            const period = normalizePeriod(spot.period);
            const actualCost = normalizeSpotCost(spot.actualCost);
            const note = typeof spot.note === 'string' ? spot.note.trim().slice(0, 200) : '';
            return {
                day: normalizeDay(spot.day),
                period,
                time: String(spot.time || DEFAULT_TIMES[period]).trim(),
                name: String(spot.name || '未知景点').trim(),
                lat: normalizeCoordinate(spot.lat),
                lng: normalizeCoordinate(spot.lng),
                tag: String(spot.tag || '景点').trim(),
                icon: String(spot.icon || '📍').trim(),
                desc: String(spot.desc || '').trim(),
                alts: Array.isArray(spot.alts) ? spot.alts.map(String).filter(Boolean).slice(0, ALTERNATIVE_LIMIT) : [],
                sources: cloneSources(spot.sources),
                cost: normalizeSpotCost(spot.cost),
                costNote: String(spot.costNote || '').trim().slice(0, TIPS_TEXT_LENGTH),
                tips: normalizeSpotTips(spot.tips),
                ...(spot.located ? { located: String(spot.located) } : {}),
                ...(spot.checked ? { checked: true } : {}),
                ...(actualCost !== null ? { actualCost } : {}),
                ...(note ? { note } : {})
            };
        });
    }

    // 人均花费（元）：数字或 "60元"、"免费" 这类文本；拿不到时为 null，不当成 0
    function normalizeSpotCost(value) {
        if (value === null || value === undefined || value === '') return null;
        if (typeof value === 'string' && /免费|不要钱|无需门票/.test(value)) return 0;
        const cost = typeof value === 'number' ? value : Number(String(value).replace(/[,，]/g, '').match(/\d+(\.\d+)?/)?.[0]);
        return Number.isFinite(cost) && cost >= 0 && cost <= COST_LIMIT ? Math.round(cost) : null;
    }

    // 游玩参考：模型整理的亮点和注意事项，没有可用内容时为 null
    function normalizeSpotTips(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        const text = item => typeof item === 'string' ? item.trim().slice(0, TIPS_TEXT_LENGTH) : '';
        const list = items => (Array.isArray(items) ? items : []).map(text).filter(Boolean).slice(0, TIPS_ITEM_LIMIT);
        const tips = {
            summary: text(value.summary),
            highlights: list(value.highlights),
            tips: list(value.tips),
            duration: text(value.duration),
            bestTime: text(value.bestTime),
            suitable: text(value.suitable)
        };
        return tips.summary || tips.highlights.length || tips.tips.length ? tips : null;
    }

    function amapCost(spot) {
        const amap = (spot.sources || []).find(source => source.id === 'amap');
        return normalizeSpotCost(amap?.detail?.cost || amap?.cost);
    }

    // 人均费用估算：景点门票/消费（模型估算，缺失时用高德人均）+ 住宿（天数-1 晚）+ 每日餐饮和市内交通
    function estimateBudget(trip) {
        const spots = normalizeItinerary(trip?.spots || []);
        const basis = trip?.costBasis && typeof trip.costBasis === 'object' ? trip.costBasis : {};
        const days = Math.max(1, Number(trip?.days) || 1);
        const nights = days - 1;
        const daily = key => normalizeSpotCost(basis[key]);
        const priced = spots.map(spot => ({ name: spot.name, cost: spot.cost ?? amapCost(spot) }));
        const known = priced.filter(item => item.cost !== null);
        const hasBasis = ['hotel', 'food', 'transport'].some(key => daily(key) !== null);
        if (!known.length && !hasBasis) return null;
        const tickets = known.reduce((sum, item) => sum + item.cost, 0);
        const stayPrices = normalizeStays(trip?.stays).map(stay => stay.price).filter(price => price !== null);
        // 每晚都有住宿建议价时按建议价算，否则按当地每日住宿参考价
        const hotel = nights && stayPrices.length === nights
            ? stayPrices.reduce((sum, price) => sum + price, 0)
            : (daily('hotel') || 0) * nights;
        const food = (daily('food') || 0) * days;
        const transport = (daily('transport') || 0) * days;
        return {
            total: tickets + hotel + food + transport,
            tickets,
            hotel,
            food,
            transport,
            days,
            nights,
            unpriced: priced.filter(item => item.cost === null).map(item => item.name)
        };
    }

    // 住宿建议：第 N 天晚上住哪片区域
    function normalizeStays(value) {
        return (Array.isArray(value) ? value : []).map(stay => {
            if (!stay || typeof stay !== 'object') return null;
            let day;
            try { day = normalizeDay(stay.day); } catch { return null; }
            const area = String(stay.area || '').trim().slice(0, TIPS_TEXT_LENGTH);
            if (!area) return null;
            return { day, area, reason: String(stay.reason || '').trim().slice(0, TIPS_TEXT_LENGTH), price: normalizeSpotCost(stay.price) };
        }).filter(Boolean);
    }

    function legKey(from, to) {
        return `${from.name}→${to.name}`;
    }

    function originLegKey(to) {
        return `${ORIGIN_NAME}→${to.name}`;
    }

    function normalizeOrigin(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        const name = String(value.name || '').trim().slice(0, 80);
        const address = String(value.address || '').trim().slice(0, 120);
        const city = String(value.city || '').trim().slice(0, 40);
        const district = String(value.district || '').trim().slice(0, 40);
        const adcode = /^\d{6}$/.test(String(value.adcode || '')) ? String(value.adcode) : '';
        const lat = normalizeCoordinate(value.lat);
        const lng = normalizeCoordinate(value.lng);
        const hasCoords = isValidCoordinate({ lat, lng });
        const radius = Number(value.radiusKm);
        const radiusKm = Number.isFinite(radius) && radius >= RADIUS_MIN_KM && radius <= RADIUS_MAX_KM ? Math.round(radius) : null;
        if (!name && !address && !city && !hasCoords) return null;
        return {
            name: name || district || city || ORIGIN_NAME,
            ...(address ? { address } : {}),
            ...(city ? { city } : {}),
            ...(district ? { district } : {}),
            ...(adcode ? { adcode } : {}),
            ...(hasCoords ? { lat, lng } : {}),
            ...(radiusKm !== null ? { radiusKm } : {})
        };
    }

    // 同一天相邻两站组成一段路，天与天之间不算；有起点坐标时补上“当前位置→第1天首站”
    function travelPairs(spots, origin) {
        const sorted = sortItinerary(spots).filter(isValidCoordinate);
        const pairs = sorted.slice(1).map((to, index) => ({ from: sorted[index], to })).filter(pair => pair.from.day === pair.to.day)
            .map(({ from, to }) => ({ key: legKey(from, to), day: to.day, from: { name: from.name, lat: from.lat, lng: from.lng }, to: { name: to.name, lat: to.lat, lng: to.lng } }));
        const normalizedOrigin = normalizeOrigin(origin);
        const firstDaySpot = sorted.find(spot => spot.day === '第1天');
        if (normalizedOrigin && isValidCoordinate(normalizedOrigin) && firstDaySpot) {
            pairs.unshift({
                key: originLegKey(firstDaySpot),
                day: firstDaySpot.day,
                isOrigin: true,
                from: { name: ORIGIN_NAME, lat: normalizedOrigin.lat, lng: normalizedOrigin.lng },
                to: { name: firstDaySpot.name, lat: firstDaySpot.lat, lng: firstDaySpot.lng }
            });
        }
        return pairs;
    }

    function formatMinutes(minutes) {
        if (minutes < 60) return `${minutes} 分钟`;
        const rest = minutes % 60;
        return `${Math.floor(minutes / 60)} 小时${rest ? ` ${rest} 分` : ''}`;
    }

    function normalizeCoordinate(value) {
        if (typeof value === 'number') return value;
        if (typeof value === 'string' && value.trim()) return Number(value);
        return NaN;
    }

    function cloneSources(sources = []) {
        if (!Array.isArray(sources) || sources.some(source => !source || typeof source !== 'object' || Array.isArray(source))) {
            throw new TypeError('景点来源必须是对象数组');
        }
        return sources.map(source => {
            if (source.href) {
                const url = new URL(source.href);
                if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError('来源链接必须使用 HTTP 或 HTTPS');
            }
            return { ...source };
        });
    }

    function expectedSlots(days) {
        return Array.from({ length: Number(days) || 0 }, (_, dayIndex) => {
            return PERIODS.map(period => ({ day: `第${dayIndex + 1}天`, period }));
        }).flat();
    }

    function makeSlotKey(slot) {
        return `${slot.day}|${slot.period}`;
    }

    function getDayNumber(day) {
        const match = String(day || '').match(/\d+/);
        return match ? Number(match[0]) : Number.MAX_SAFE_INTEGER;
    }

    function getPeriodRank(period) {
        const rank = PERIODS.findIndex(item => String(period || '').includes(item));
        return rank === -1 ? PERIODS.length : rank;
    }

    function sortItinerary(spots) {
        return normalizeItinerary(spots).sort((left, right) => {
            const dayDelta = getDayNumber(left.day) - getDayNumber(right.day);
            if (dayDelta !== 0) return dayDelta;
            const periodDelta = getPeriodRank(left.period) - getPeriodRank(right.period);
            if (periodDelta !== 0) return periodDelta;
            return String(left.time).localeCompare(String(right.time), 'zh-CN');
        });
    }

    function validateItinerary(spots, days) {
        const normalized = normalizeItinerary(spots);
        const validSpots = normalized.filter(spot => spot.name && isValidCoordinate(spot));
        const occupied = new Set(validSpots.map(spot => makeSlotKey(spot)));
        const missingSlots = expectedSlots(days).filter(slot => !occupied.has(makeSlotKey(slot)));
        return {
            isComplete: missingSlots.length === 0,
            expectedCount: expectedSlots(days).length,
            actualCount: validSpots.length,
            missingSlots,
            validSpots
        };
    }

    function auditItineraryQuality(spots, origin = null) {
        const normalized = normalizeItinerary(spots);
        const invalidCoordinates = normalized.filter(spot => !isValidCoordinate(spot));
        const duplicateNames = findDuplicateNames(normalized);
        const longJumps = findLongJumps(normalized);
        const outOfRadius = findOutOfRadius(normalized, origin);
        return {
            isReliable: invalidCoordinates.length === 0 && duplicateNames.length === 0 && longJumps.length === 0 && outOfRadius.length === 0,
            invalidCoordinates,
            duplicateNames,
            longJumps,
            outOfRadius
        };
    }

    function findOutOfRadius(spots, origin) {
        const start = normalizeOrigin(origin);
        if (!start || !isValidCoordinate(start) || !start.radiusKm) return [];
        const limitKm = start.radiusKm * 1.25;
        return spots.filter(isValidCoordinate).map(spot => ({
            name: spot.name,
            day: spot.day,
            km: roundDistance(distanceKm(start, spot)),
            radiusKm: start.radiusKm
        })).filter(item => item.km > limitKm);
    }

    function isValidCoordinate(spot) {
        return Number.isFinite(spot.lat) && Number.isFinite(spot.lng)
            && Math.abs(spot.lat) <= LATITUDE_LIMIT && Math.abs(spot.lng) <= LONGITUDE_LIMIT;
    }

    function findDuplicateNames(spots) {
        const counts = new Map();
        spots.forEach(spot => counts.set(spot.name, (counts.get(spot.name) || 0) + 1));
        return Array.from(counts).filter(([, count]) => count > 1).map(([name]) => name);
    }

    function findLongJumps(spots) {
        const sorted = sortItinerary(spots);
        return sorted.slice(1).map((spot, index) => {
            const previous = sorted[index];
            const km = distanceKm(previous, spot);
            return { from: previous.name, to: spot.name, km: roundDistance(km), day: spot.day };
        }).filter(jump => jump.km > LONG_JUMP_KM);
    }

    function buildRouteSummary(spots) {
        const normalized = normalizeItinerary(spots);
        if (normalized.some(spot => !isValidCoordinate(spot))) {
            throw new TypeError('无法为坐标无效的景点计算路线');
        }
        const legs = normalized.slice(1).map((spot, index) => {
            const previous = normalized[index];
            return { from: previous.name, to: spot.name, km: roundDistance(distanceKm(previous, spot)), mode: 'estimated' };
        });
        return {
            mode: 'estimated',
            provider: 'local-haversine',
            totalKm: roundDistance(legs.reduce((sum, leg) => sum + leg.km, 0)),
            legs
        };
    }

    function distanceKm(left, right) {
        const dLat = toRad(right.lat - left.lat);
        const dLng = toRad(right.lng - left.lng);
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(left.lat)) * Math.cos(toRad(right.lat)) * Math.sin(dLng / 2) ** 2;
        // 浮点误差可能令对跖点的 a 略大于 1。
        const arc = Math.min(1, Math.max(0, a));
        return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(arc), Math.sqrt(1 - arc));
    }

    function toRad(value) {
        return value * Math.PI / HALF_CIRCLE_DEGREES;
    }

    function roundDistance(value) {
        return Math.round(value * DISTANCE_PRECISION) / DISTANCE_PRECISION;
    }

    function describePreferences(preferences) {
        const prefs = preferences || {};
        const parts = [
            `旅行节奏：${prefs.pace || '标准'}`,
            `预算倾向：${prefs.budget || '均衡'}`,
            `兴趣主题：${prefs.theme || '经典地标+在地体验'}`,
            `出行方式：${prefs.transport || '公共交通优先'}`
        ];
        if (prefs.hotel) parts.push(`已订住宿/酒店区域：${prefs.hotel}（请尽量围绕该区域合理安排首尾顺路）`);
        if (prefs.notes) parts.push(`特别要求/避雷：${prefs.notes}`);
        return parts.join('；');
    }

    // 按天做地理顺路优化（近邻 + 2-opt），保留每天的分组和时段槽位，减少折返绕路
    function optimizeRouteByDay(spots, origin = null) {
        const sorted = sortItinerary(spots);
        const startOrigin = normalizeOrigin(origin);
        const hasOrigin = Boolean(startOrigin && isValidCoordinate(startOrigin));
        const dayNames = [...new Set(sorted.map(spot => spot.day))];
        const result = [];
        dayNames.forEach(dayName => {
            const daySpots = sorted.filter(spot => spot.day === dayName);
            const valid = daySpots.filter(isValidCoordinate);
            if (valid.length < 3) {
                result.push(...daySpots);
                return;
            }
            const slots = daySpots.map(spot => ({ period: spot.period, time: spot.time }));
            const anchor = dayName === '第1天' && hasOrigin ? startOrigin : null;
            const ordered = optimizeSequence(valid, anchor);
            const invalid = daySpots.filter(spot => !isValidCoordinate(spot));
            const combined = [...ordered, ...invalid];
            combined.forEach((spot, idx) => {
                result.push({ ...spot, period: slots[idx].period, time: slots[idx].time });
            });
        });
        return result;
    }

    function optimizeSequence(points, anchor) {
        const remaining = points.slice();
        const route = [];
        let currentIndex = 0;
        if (anchor) {
            let bestDist = Infinity;
            remaining.forEach((pt, idx) => {
                const d = distanceKm(anchor, pt);
                if (d < bestDist) { bestDist = d; currentIndex = idx; }
            });
        }
        route.push(remaining.splice(currentIndex, 1)[0]);
        while (remaining.length) {
            const last = route[route.length - 1];
            let bestIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < remaining.length; i++) {
                const d = distanceKm(last, remaining[i]);
                if (d < bestDist) { bestDist = d; bestIdx = i; }
            }
            route.push(remaining.splice(bestIdx, 1)[0]);
        }
        // 2-opt 局部改善（固定起点，避免把第1站大幅打乱）
        let improved = true;
        let passes = 0;
        while (improved && passes < 10) {
            improved = false;
            passes++;
            for (let i = 1; i < route.length - 1; i++) {
                for (let j = i + 1; j < route.length; j++) {
                    const before = segmentLength(route, i - 1, i) + (j + 1 < route.length ? segmentLength(route, j, j + 1) : 0);
                    const after = distanceKm(route[i - 1], route[j]) + (j + 1 < route.length ? distanceKm(route[i], route[j + 1]) : 0);
                    if (after + 0.05 < before) {
                        const reversed = route.slice(i, j + 1).reverse();
                        route.splice(i, j - i + 1, ...reversed);
                        improved = true;
                    }
                }
            }
        }
        return route;
    }

    function segmentLength(route, a, b) {
        return distanceKm(route[a], route[b]);
    }

    // 生成智能行前打包与预约清单，并与已有勾选/自定义项合并
    const BOOKING_PATTERN = /故宫|博物院|博物馆|纪念馆|美术馆|兵马俑|长城|迪士尼|环球|乐园|海洋馆|动物园|索道|缆车|游船|演出|预约|抢票|景区/;

    function buildChecklist(trip, weatherCasts = []) {
        const auto = [];
        const add = (id, category, text) => {
            if (!auto.some(item => item.id === id)) auto.push({ id, category, text, done: false });
        };
        add('doc-id', '证件与财务', '身份证 / 常用证件与手机充电线');
        add('gear-power', '随身物品', '充电宝、耳机与轻便双肩包');
        if (Number(trip?.days) > 1) {
            add('pack-clothes', '衣物与洗护', `${trip.days} 天换洗衣物与个人洗漱用品`);
            add('pack-hotel', '行前确认', '核对酒店入住时间与交通票据');
        }
        if (trip?.preferences?.transport === '自驾') {
            add('drive-license', '证件与财务', '驾驶证、行驶证与车载手机支架');
        }
        if (trip?.preferences?.theme === '亲子轻松') {
            add('kids-pack', '随身物品', '儿童常用药、湿巾、保温杯与小零食');
        }
        // 天气联动
        const casts = Array.isArray(weatherCasts) ? weatherCasts : [];
        const wet = casts.some(c => /雨|雪/.test(`${c.day || ''}${c.night || ''}`));
        const hot = casts.some(c => Number(c.high) >= 28);
        const cold = casts.some(c => Number(c.low) <= 8);
        const swing = casts.some(c => Number.isFinite(Number(c.high)) && Number.isFinite(Number(c.low)) && (Number(c.high) - Number(c.low)) >= 10);
        if (wet) add('weather-rain', '天气准备', '晴雨伞 / 一次性雨衣与防滑防水鞋（预报有雨雪）');
        if (hot) add('weather-sun', '天气准备', '防晒霜、墨镜、遮阳帽与便携水杯（气温较高）');
        if (cold) add('weather-cold', '天气准备', '防风保暖外套 / 围巾（早晚气温较低）');
        if (swing) add('weather-layer', '天气准备', '可叠穿薄外套（昼夜温差较大）');
        // 景点预约提醒
        const spots = Array.isArray(trip?.spots) ? trip.spots : [];
        spots.forEach(spot => {
            const hay = `${spot.name || ''} ${spot.tag || ''} ${spot.desc || ''} ${(spot.tips?.tips || []).join(' ')}`;
            if (BOOKING_PATTERN.test(hay)) {
                add(`book-${spot.name}`, '提前预约', `提前确认「${spot.name}」门票预约与闭馆日`);
            }
        });
        const existing = Array.isArray(trip?.checklist) ? trip.checklist : [];
        const existingMap = new Map(existing.map(item => [item.id, item]));
        const merged = auto.map(item => {
            const prev = existingMap.get(item.id);
            return prev ? { ...item, done: Boolean(prev.done) } : item;
        });
        const autoIds = new Set(auto.map(item => item.id));
        existing.forEach(item => {
            if (item && item.id && !autoIds.has(item.id) && item.custom) {
                merged.push({ id: String(item.id), category: item.category || '自定义', text: String(item.text || '').slice(0, 80), done: Boolean(item.done), custom: true });
            }
        });
        return merged;
    }

    function buildAmapNavUrl(to, from = null, mode = 'car') {
        if (!to || !isValidCoordinate(to)) return '';
        const modeMap = { walk: 'walk', transit: 'bus', taxi: 'car', drive: 'car', bus: 'bus', car: 'car' };
        const navMode = modeMap[mode] || 'car';
        const params = new URLSearchParams({
            to: `${Number(to.lng).toFixed(6)},${Number(to.lat).toFixed(6)},${String(to.name || '目的地').trim()}`,
            mode: navMode,
            policy: '1',
            src: 'xunjing',
            coordinate: 'gaode',
            callnative: '1'
        });
        if (from && isValidCoordinate(from)) {
            params.set('from', `${Number(from.lng).toFixed(6)},${Number(from.lat).toFixed(6)},${String(from.name || '起点').trim()}`);
        }
        return `https://uri.amap.com/navigation?${params.toString()}`;
    }

    function buildSpotSchema() {
        return '{"day":"第1天","period":"上午","time":"09:00","name":"景点全称","lat":纬度数字,"lng":经度数字,"tag":"分类","icon":"📍","desc":"20字以内亮点","alts":["同类备选A","同类备选B"]}';
    }

    // 出发日期和天气预报，例如 ["第1天 小雨 8~14℃"]；下雨的日子让模型多排室内
    function describeDates(options) {
        if (!options.startDate) return [];
        const lines = [`出发日期：${options.startDate}，景点安排要符合当季情况。`];
        const weather = options.weather || [];
        if (weather.length) lines.push(`天气预报：${weather.join('；')}。下雨或下雪的日子多安排室内景点。`);
        return lines;
    }

    function describeOrigin(options) {
        const origin = normalizeOrigin(options.origin);
        if (!origin) return null;
        const label = origin.city && origin.name && !origin.name.includes(origin.city)
            ? `${origin.city} · ${origin.name}`
            : (origin.name || origin.city);
        const coord = isValidCoordinate(origin) ? `（纬度 ${origin.lat.toFixed(4)}，经度 ${origin.lng.toFixed(4)}）` : '';
        const address = origin.address && origin.address !== label ? `，详细地址：${origin.address}` : '';
        const radiusKm = origin.radiusKm || Number(options.radiusKm) || 15;
        return { label, coord, address, radiusKm };
    }

    function buildFullPlanPrompt(options) {
        const { dest, days, preferences } = options;
        const count = (Number(days) || 1) * PERIODS.length;
        const nearby = describeOrigin(options);
        if (nearby) {
            return [
                `用户当前位于【${nearby.label}】${nearby.coord}${nearby.address}。请以当前位置为起点，围绕周边约 ${nearby.radiusKm} 公里范围内规划 ${days} 天微旅行路线，必须输出完整 ${count} 个景点。`,
                `偏好：${describePreferences(preferences)}。`,
                ...describeDates(options),
                `硬性规则：第1天上午第一站从当前位置出发，距离要近且顺路；所有景点都必须控制在起点周边约 ${nearby.radiusKm} 公里内，不要安排超出范围的远途景点；每天必须且只能包含上午、下午、晚上各 1 个景点；不要重复景点；坐标必须真实；路线顺序要顺路。`,
                '每个景点必须提供 1 到 3 个同类备选景点放在 alts 数组。',
                '只能输出严格 JSON 数组，不要 Markdown，不要解释，不要多余文字。',
                `单项格式：${buildSpotSchema()}`
            ].join('\n');
        }
        return [
            `为【${dest}】规划 ${days} 天旅行路线，必须输出完整 ${count} 个景点。`,
            `偏好：${describePreferences(preferences)}。`,
            ...describeDates(options),
            '硬性规则：每天必须且只能包含上午、下午、晚上各 1 个景点；不要重复景点；坐标必须真实；路线顺序要顺路。',
            '每个景点必须提供 1 到 3 个同类备选景点放在 alts 数组。',
            '只能输出严格 JSON 数组，不要 Markdown，不要解释，不要多余文字。',
            `单项格式：${buildSpotSchema()}`
        ].join('\n');
    }

    function buildRepairPrompt(options) {
        const { dest, preferences, existingSpots, missingSlots } = options;
        const missingText = missingSlots.map(slot => `${slot.day}${slot.period}`).join('、');
        const existingText = normalizeItinerary(existingSpots).map(spot => spot.name).join('、');
        const nearby = describeOrigin(options);
        const header = nearby
            ? `以当前位置【${nearby.label}】${nearby.coord}为起点、周边约 ${nearby.radiusKm} 公里范围内补全缺失行程，只补这些时段：${missingText}。`
            : `为【${dest}】补全缺失行程，只补这些时段：${missingText}。`;
        return [
            header,
            `偏好：${describePreferences(preferences)}。`,
            `已有景点：${existingText || '暂无'}。`,
            nearby ? `所有补全景点都应位于起点周边约 ${nearby.radiusKm} 公里内，不要重复已有景点；每个缺失时段必须返回 1 个景点；坐标必须真实。` : '不要重复已有景点；每个缺失时段必须返回 1 个景点；坐标必须真实。',
            '只能输出严格 JSON 数组，不要 Markdown，不要解释，不要多余文字。',
            `单项格式：${buildSpotSchema()}`
        ].join('\n');
    }

    const api = {
        PERIODS,
        ORIGIN_NAME,
        forceExtractJSON,
        normalizeItinerary,
        sortItinerary,
        validateItinerary,
        auditItineraryQuality,
        isValidCoordinate,
        buildRouteSummary,
        expectedSlots,
        buildFullPlanPrompt,
        buildRepairPrompt,
        normalizeSpotCost,
        normalizeSpotTips,
        normalizeStays,
        normalizeOrigin,
        estimateBudget,
        distanceKm,
        legKey,
        originLegKey,
        travelPairs,
        formatMinutes,
        optimizeRouteByDay,
        buildChecklist,
        buildAmapNavUrl
    };

    root.PlannerCore = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
