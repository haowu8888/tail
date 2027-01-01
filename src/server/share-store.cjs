'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { httpError } = require('./http-errors.cjs');

const MAX_SHARE_BYTES = 512 * 1024;
const ID_PATTERN = /^[A-Za-z0-9_-]{10}$/;
const MEMORY_CACHE_TTL_MS = 60_000;

// 分享短链接：行程存成服务端文件，链接只带 10 位 ID；配合 SQLite share_index（或内存缓存）避免每次全量扫盘
function createShareStore({ dir, db = null }) {
    let hydrated = false;
    let memoryCache = null;

    async function save(trip, options = {}) {
        if (!trip || typeof trip !== 'object' || typeof trip.dest !== 'string' || !Array.isArray(trip.spots)) {
            throw httpError({ status: 400, code: 'BAD_REQUEST', message: '分享内容必须是完整行程' });
        }
        const text = JSON.stringify(trip);
        if (Buffer.byteLength(text) > MAX_SHARE_BYTES) {
            throw httpError({ status: 413, code: 'TOO_LARGE', message: '行程太大，无法生成短链接' });
        }
        const id = createHash('sha256').update(text).digest('base64url').slice(0, 10);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, `${id}.json`), text, { flag: 'wx' }).catch(error => {
            if (error.code !== 'EEXIST') throw error;
        });
        const meta = extractMeta(id, trip, new Date().toISOString(), options.isPublic !== false);
        upsertIndex(meta);
        memoryCache = null;
        return id;
    }

    async function load(id) {
        if (!ID_PATTERN.test(id)) throw notFound();
        try {
            return JSON.parse(await fs.readFile(path.join(dir, `${id}.json`), 'utf8'));
        } catch (error) {
            if (error.code === 'ENOENT') throw notFound();
            throw error;
        }
    }

    async function list(limit = 500, options = {}) {
        const safeLimit = Math.max(0, Number(limit) || 0);
        if (!safeLimit) return [];
        const publicOnly = Boolean(options.publicOnly);
        if (db) {
            if (!hydrated) {
                await hydrateIndexFromDisk();
                hydrated = true;
            }
            const where = publicOnly ? 'WHERE is_public = 1' : '';
            return db.prepare(`
                SELECT id, dest, title, days, spot_count AS spotCount, theme, is_public AS isPublic, updated_at AS updatedAt
                FROM share_index ${where}
                ORDER BY updated_at DESC LIMIT ?
            `).all(safeLimit).map(row => ({ ...row, isPublic: Boolean(row.isPublic) }));
        }
        if (memoryCache && memoryCache.expiresAt > Date.now()) {
            const filtered = publicOnly ? memoryCache.items.filter(item => item.isPublic !== false) : memoryCache.items;
            return filtered.slice(0, safeLimit);
        }
        const items = await scanDisk();
        memoryCache = { items, expiresAt: Date.now() + MEMORY_CACHE_TTL_MS };
        const filtered = publicOnly ? items.filter(item => item.isPublic !== false) : items;
        return filtered.slice(0, safeLimit);
    }

    function upsertIndex(meta) {
        if (!db) return;
        try {
            db.prepare(`
                INSERT INTO share_index (id, dest, title, days, spot_count, theme, is_public, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    is_public = CASE WHEN excluded.is_public = 1 THEN 1 ELSE share_index.is_public END,
                    updated_at = excluded.updated_at
            `).run(meta.id, meta.dest, meta.title, meta.days, meta.spotCount, meta.theme, meta.isPublic ? 1 : 0, meta.updatedAt);
        } catch {
            // 忽略索引表写入异常
        }
    }

    async function hydrateIndexFromDisk() {
        const existing = Number(db.prepare('SELECT COUNT(*) AS total FROM share_index').get()?.total || 0);
        if (existing > 0) return;
        const items = await scanDisk();
        for (const item of items) upsertIndex(item);
    }

    async function scanDisk() {
        let entries;
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch (error) {
            if (error.code === 'ENOENT') return [];
            throw error;
        }
        const items = [];
        for (const entry of entries) {
            if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
            const id = entry.name.slice(0, -5);
            if (!ID_PATTERN.test(id)) continue;
            const filePath = path.join(dir, entry.name);
            try {
                const [stat, raw] = await Promise.all([
                    fs.stat(filePath),
                    fs.readFile(filePath, 'utf8')
                ]);
                const trip = JSON.parse(raw);
                if (!trip || typeof trip.dest !== 'string' || !Array.isArray(trip.spots)) continue;
                items.push(extractMeta(id, trip, new Date(stat.mtimeMs).toISOString(), true));
            } catch {
                // Skip unreadable or malformed share files
            }
        }
        items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return items;
    }

    return { save, load, list };
}

function extractMeta(id, trip, updatedAt, isPublic) {
    return {
        id,
        dest: String(trip.dest).trim(),
        title: String(trip.title || `${trip.dest} 行程`).trim(),
        days: Number(trip.days || 1),
        spotCount: trip.spots.length,
        theme: String(trip.preferences?.theme || '').trim(),
        isPublic: Boolean(isPublic),
        updatedAt
    };
}

function notFound() {
    return httpError({ status: 404, code: 'NOT_FOUND', message: '分享的行程不存在或已失效' });
}

module.exports = { createShareStore };
