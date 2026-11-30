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

    return { save, load };
}

function notFound() {
    return httpError({ status: 404, code: 'NOT_FOUND', message: '分享的行程不存在或已失效' });
}

module.exports = { createShareStore };
