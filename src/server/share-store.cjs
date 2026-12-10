'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { httpError } = require('./http-errors.cjs');

const MAX_SHARE_BYTES = 512 * 1024;
const ID_PATTERN = /^[A-Za-z0-9_-]{10}$/;

// 分享短链接：行程存成服务端文件，链接只带 10 位 ID；同一份行程得到同一个 ID
function createShareStore({ dir }) {
    async function save(trip) {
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

    async function list(limit = 500) {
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
                items.push({
                    id,
                    dest: String(trip.dest).trim(),
                    title: String(trip.title || `${trip.dest} 行程`).trim(),
                    days: Number(trip.days || 1),
                    spotCount: trip.spots.length,
                    theme: String(trip.preferences?.theme || '').trim(),
                    updatedAt: new Date(stat.mtimeMs).toISOString()
                });
            } catch {
                // Skip unreadable or malformed share files
            }
        }
        items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return items.slice(0, Math.max(0, limit));
    }

    return { save, load, list };
}

function notFound() {
    return httpError({ status: 404, code: 'NOT_FOUND', message: '分享的行程不存在或已失效' });
}

module.exports = { createShareStore };
