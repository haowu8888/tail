'use strict';

const { httpError } = require('./http-errors.cjs');

const MAX_TRIP_BYTES = 512 * 1024;
const MAX_TRIPS_PER_USER = 50;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

// 云端行程档案：按账号持久化到 SQLite，跨设备同步
function createTripsStore({ db }) {
    function list(userId, limit = MAX_TRIPS_PER_USER) {
        const safeLimit = Math.min(MAX_TRIPS_PER_USER, Math.max(1, Number(limit) || MAX_TRIPS_PER_USER));
        const rows = db.prepare(`
            SELECT trip_json FROM user_trips
            WHERE user_id = ?
            ORDER BY updated_at DESC
            LIMIT ?
        `).all(userId, safeLimit);
        const items = [];
        for (const row of rows) {
            try {
                items.push(JSON.parse(row.trip_json));
            } catch {
                // Skip corrupted row
            }
        }
        return items;
    }

    function save(userId, trip) {
        if (!trip || typeof trip !== 'object' || typeof trip.dest !== 'string' || !Array.isArray(trip.spots)) {
            throw badRequest('行程内容不完整');
        }
        const tripId = String(trip.id || '').trim();
        if (!ID_PATTERN.test(tripId)) throw badRequest('行程 ID 无效');
        const title = String(trip.title || `${trip.dest} 行程`).trim().slice(0, 120);
        const dest = String(trip.dest).trim().slice(0, 60);
        const days = Math.max(1, Math.min(30, Number(trip.days) || 1));
        const normalized = { ...trip, id: tripId, title, dest, days };
        const raw = JSON.stringify(normalized);
        if (Buffer.byteLength(raw) > MAX_TRIP_BYTES) {
            throw httpError({ status: 413, code: 'TOO_LARGE', message: '行程数据过大，无法同步到云端' });
        }
        db.prepare(`
            INSERT INTO user_trips (user_id, trip_id, title, dest, days, trip_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
            ON CONFLICT(user_id, trip_id) DO UPDATE SET
                title = excluded.title,
                dest = excluded.dest,
                days = excluded.days,
                trip_json = excluded.trip_json,
                updated_at = excluded.updated_at
        `).run(userId, tripId, title, dest, days, raw);
        // 每个用户最多保留最近 MAX_TRIPS_PER_USER 条
        db.prepare(`
            DELETE FROM user_trips
            WHERE user_id = ? AND trip_id NOT IN (
                SELECT trip_id FROM user_trips WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?
            )
        `).run(userId, userId, MAX_TRIPS_PER_USER);
        return normalized;
    }

    function rename(userId, tripId, title) {
        if (!ID_PATTERN.test(String(tripId || ''))) throw badRequest('行程 ID 无效');
        const cleanTitle = String(title || '').trim().slice(0, 120);
        if (!cleanTitle) throw badRequest('标题不能为空');
        const row = db.prepare('SELECT trip_json FROM user_trips WHERE user_id = ? AND trip_id = ?').get(userId, tripId);
        if (!row) throw httpError({ status: 404, code: 'NOT_FOUND', message: '云端行程不存在' });
        const trip = { ...JSON.parse(row.trip_json), title: cleanTitle };
        db.prepare(`
            UPDATE user_trips
            SET title = ?, trip_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE user_id = ? AND trip_id = ?
        `).run(cleanTitle, JSON.stringify(trip), userId, tripId);
        return trip;
    }

    function remove(userId, tripId) {
        if (!ID_PATTERN.test(String(tripId || ''))) throw badRequest('行程 ID 无效');
        db.prepare('DELETE FROM user_trips WHERE user_id = ? AND trip_id = ?').run(userId, tripId);
        return { ok: true };
    }

    return { list, save, rename, remove };
}

function badRequest(message) {
    return httpError({ status: 400, code: 'BAD_REQUEST', message });
}

module.exports = { createTripsStore };
