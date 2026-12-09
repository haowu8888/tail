'use strict';

const { createHash, randomInt } = require('node:crypto');
const { transaction } = require('./db.cjs');
const { httpError } = require('./http-errors.cjs');

// 去掉 0/O/1/I 这类容易看错的字符；格式 XJ-XXXX-XXXX-XXXX
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_BATCH = 200;
const MAX_POINTS = 100_000;

function createRedeem({ db, accounts, now = () => new Date() }) {
    return {
        generate({ points, count, note }) {
            const value = Number(points);
            const total = Number(count);
            if (!Number.isInteger(value) || value < 1 || value > MAX_POINTS) throw badRequest(`每张积分需要 1 到 ${MAX_POINTS}`);
            if (!Number.isInteger(total) || total < 1 || total > MAX_BATCH) throw badRequest(`一次最多生成 ${MAX_BATCH} 张`);
            const label = String(note || '').trim().slice(0, 40);
            return transaction(db, () => Array.from({ length: total }, () => {
                const code = newCode();
                db.prepare('INSERT INTO redeem_codes (code_hash, tail, points, note) VALUES (?, ?, ?, ?)').run(hashCode(code), code.slice(-4), value, label);
                return code;
            }));
        },

        list(limit = 200) {
            return db.prepare(`
                SELECT r.id, r.tail, r.points, r.note, r.status, r.created_at AS createdAt, r.used_at AS usedAt, u.email AS usedBy
                FROM redeem_codes r LEFT JOIN users u ON u.id = r.used_by
                ORDER BY r.id DESC LIMIT ?
            `).all(limit).map(row => ({ ...row }));
        },

        void(id) {
            const result = db.prepare("UPDATE redeem_codes SET status = 'void' WHERE id = ? AND status = 'active'").run(id);
            if (Number(result.changes) !== 1) throw badRequest('只有未使用的兑换码可以作废');
        },

        // 先占住兑换码再入账；接了通行证时入账是远程调用，失败就把码放回去
        async redeem(user, input) {
            const code = normalizeCode(input?.code);
            const row = db.prepare('SELECT * FROM redeem_codes WHERE code_hash = ?').get(hashCode(code));
            if (!row || row.status === 'void') throw badRequest('兑换码无效');
            if (row.status === 'used') throw badRequest('兑换码已被使用');
            const claimed = db.prepare("UPDATE redeem_codes SET status = 'used', used_by = ?, used_at = ? WHERE id = ? AND status = 'active'")
                .run(user.id, now().toISOString(), row.id);
            if (Number(claimed.changes) !== 1) throw badRequest('兑换码已被使用');
            try {
                const balance = await accounts.credit(user.id, row.points, 'redeem', `兑换码 …${row.tail}`, `xjredeem:${row.id}`);
                return { points: row.points, balance };
            } catch (error) {
                db.prepare("UPDATE redeem_codes SET status = 'active', used_by = NULL, used_at = NULL WHERE id = ? AND used_by = ?").run(row.id, user.id);
                throw error;
            }
        }
    };
}

function newCode() {
    const part = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    return `XJ-${part()}-${part()}-${part()}`;
}

function normalizeCode(value) {
    const raw = String(value || '').toUpperCase().replace(/[\s-]/g, '');
    const body = raw.length === 14 && raw.startsWith('XJ') ? raw.slice(2) : raw;
    if (!/^[A-Z0-9]{12}$/.test(body)) throw badRequest('兑换码格式不对');
    return `XJ-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8)}`;
}

function hashCode(code) {
    return createHash('sha256').update(code).digest('hex');
}

function badRequest(message) {
    return httpError({ status: 400, code: 'BAD_REQUEST', message });
}

module.exports = { createRedeem };
