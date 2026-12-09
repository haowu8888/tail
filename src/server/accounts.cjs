'use strict';

const { createHash, randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { transaction } = require('./db.cjs');
const { httpError } = require('./http-errors.cjs');

const scryptAsync = promisify(scrypt);
const SCRYPT_COST = Object.freeze({ N: 16384, r: 8, p: 1 });
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const ACTION_LABELS = { plan: '生成行程', ideas: '推荐去哪玩', spot: '替换景点', tips: '游玩参考' };

// pass 不为空时（接入 Haowu 通行证）：登录走单点登录，余额在通行证，本地 users.points / point_ledger 只是缓存和本站流水
function createAccounts({ db, settings, pass = null, now = () => new Date() }) {
    function changePoints(userId, delta, type, note, shortError) {
        return transaction(db, () => {
            const user = db.prepare('SELECT points FROM users WHERE id = ?').get(userId);
            if (!user) throw httpError({ status: 404, code: 'NOT_FOUND', message: '用户不存在' });
            const balance = user.points + delta;
            if (balance < 0) throw shortError ? shortError(user.points) : httpError({ status: 400, code: 'BAD_REQUEST', message: `积分不够扣：当前 ${user.points}` });
            db.prepare('UPDATE users SET points = ? WHERE id = ?').run(balance, userId);
            db.prepare('INSERT INTO point_ledger (user_id, type, points, balance_after, note) VALUES (?, ?, ?, ?, ?)')
                .run(userId, type, delta, balance, String(note || '').slice(0, 200));
            return balance;
        });
    }

    // 通行证改完余额后，把新余额和这笔流水记到本地，后台统计照常可用
    function mirror(userId, delta, type, note, balance) {
        transaction(db, () => {
            db.prepare('UPDATE users SET points = ? WHERE id = ?').run(balance, userId);
            db.prepare('INSERT INTO point_ledger (user_id, type, points, balance_after, note) VALUES (?, ?, ?, ?, ?)')
                .run(userId, type, delta, balance, String(note || '').slice(0, 200));
        });
    }

    function passUserIdOf(userId) {
        const row = db.prepare('SELECT pass_user_id FROM users WHERE id = ?').get(userId);
        if (!row) throw httpError({ status: 404, code: 'NOT_FOUND', message: '用户不存在' });
        if (!row.pass_user_id) throw httpError({ status: 409, code: 'PASS_NOT_LINKED', message: '这个账号还没关联通行证，请让用户先用通行证登录一次' });
        return row.pass_user_id;
    }

    const newIdemKey = prefix => `${prefix}:${randomBytes(12).toString('base64url')}`;

    // 老账号迁到通行证：邮箱不存在就用原密码哈希建号（用原密码就能登录通行证），本地积分一次性转过去
    async function migrateUser(row) {
        const result = await pass.importUser({
            email: row.email, passwordHash: row.password_hash, balance: row.points,
            idemKey: `migrate:xunjing:${row.id}`, createdAt: row.created_at
        });
        db.prepare('UPDATE users SET pass_user_id = ?, points = ? WHERE id = ?').run(result.user.id, result.balance, row.id);
        return { ...row, pass_user_id: result.user.id, points: result.balance, created: result.created };
    }

    function createSession(userId) {
        const token = randomBytes(32).toString('base64url');
        const expiresAt = new Date(now().getTime() + SESSION_TTL_MS).toISOString();
        db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now().toISOString());
        db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hashToken(token), userId, expiresAt);
        return token;
    }

    return {
        SESSION_TTL_MS,

        hasAdmin: () => Boolean(db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get()),

        passEnabled: Boolean(pass),

        async register(input) {
            if (pass) throw passOnly();
            const email = normalizeEmail(input?.email);
            const password = validatePassword(input?.password);
            const hasAdmin = Boolean(db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get());
            if (hasAdmin && !settings.site().allowRegister) throw httpError({ status: 403, code: 'REGISTER_CLOSED', message: '暂未开放注册' });
            if (findByEmail(db, email)) throw emailTaken();
            const passwordHash = await hashPassword(password);
            const user = transaction(db, () => {
                if (findByEmail(db, email)) throw emailTaken();
                const role = db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get() ? 'user' : 'admin';
                const result = db.prepare('INSERT INTO users (email, password_hash, role, last_login_at) VALUES (?, ?, ?, ?)')
                    .run(email, passwordHash, role, now().toISOString());
                return Number(result.lastInsertRowid);
            });
            const welcome = settings.pricing().welcome;
            if (welcome > 0) changePoints(user, welcome, 'grant', '新用户赠送');
            return { user: this.getUser(user), token: createSession(user) };
        },

        async login(input) {
            if (pass) throw passOnly();
            const email = String(input?.email || '').trim().toLowerCase();
            const row = email ? findByEmail(db, email) : null;
            if (!row || !(await verifyPassword(String(input?.password || ''), row.password_hash))) {
                throw httpError({ status: 401, code: 'LOGIN_FAILED', message: '邮箱或密码错误' });
            }
            if (row.disabled) throw disabledError();
            db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now().toISOString(), row.id);
            return { user: serializeUser(row), token: createSession(row.id) };
        },

        logout(token) {
            if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
        },

        resolve(token) {
            if (!token) return null;
            const row = db.prepare(`
                SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0
            `).get(hashToken(token), now().toISOString());
            return row ? serializeUser(row) : null;
        },

        getUser(userId) {
            const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
            if (!row) throw httpError({ status: 404, code: 'NOT_FOUND', message: '用户不存在' });
            return serializeUser(row);
        },

        async changePassword(userId, input) {
            if (pass) throw passOnly('密码在 Haowu 通行证里修改');
            const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
            if (!row || !(await verifyPassword(String(input?.oldPassword || ''), row.password_hash))) {
                throw httpError({ status: 400, code: 'BAD_REQUEST', message: '原密码不对' });
            }
            await this.setPassword(userId, input?.newPassword, { keepToken: input?.keepToken });
        },

        // keepToken：改自己密码时保留当前会话，其余会话下线
        async setPassword(userId, password, { keepToken } = {}) {
            if (pass) throw passOnly('已改用 Haowu 通行证登录，请在通行证后台重设密码');
            const passwordHash = await hashPassword(validatePassword(password));
            transaction(db, () => {
                const result = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
                if (Number(result.changes) !== 1) throw httpError({ status: 404, code: 'NOT_FOUND', message: '用户不存在' });
                db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, keepToken ? hashToken(keepToken) : '');
            });
        },

        setDisabled(userId, disabled) {
            const row = db.prepare('SELECT role FROM users WHERE id = ?').get(userId);
            if (!row) throw httpError({ status: 404, code: 'NOT_FOUND', message: '用户不存在' });
            if (row.role === 'admin') throw httpError({ status: 400, code: 'BAD_REQUEST', message: '不能停用管理员' });
            transaction(db, () => {
                db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, userId);
                if (disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
            });
        },

        // 先扣后用：调用失败（非用户取消）时由 refund 退回；价格为 0 时不记流水
        // units：按量计费的数量，生成行程是天数（单价按每天算）
        async charge(user, action, detail, units = 1) {
            const cost = (settings.pricing()[action] || 0) * units;
            if (!cost) return null;
            const label = action === 'plan' ? `生成 ${units} 天行程` : ACTION_LABELS[action];
            const note = `${ACTION_LABELS[action]}${detail ? `：${detail}` : ''}`;
            const insufficient = balance => httpError({
                status: 402, code: 'INSUFFICIENT_POINTS', message: `积分不足：${label}需要 ${cost} 积分，当前 ${balance}`, details: { cost, balance }
            });
            if (!pass) {
                changePoints(user.id, -cost, 'consume', note, insufficient);
                return { userId: user.id, cost, note };
            }
            const passUserId = passUserIdOf(user.id);
            const idemKey = newIdemKey('xj');
            try {
                const result = await pass.consume(passUserId, cost, idemKey, note);
                mirror(user.id, -cost, 'consume', note, result.balance);
            } catch (error) {
                if (error.code === 'INSUFFICIENT_POINTS') throw insufficient(error.remote?.balance ?? 0);
                throw error;
            }
            return { userId: user.id, passUserId, cost, note, idemKey };
        },

        async refund(charge) {
            if (!charge) return;
            const note = `退回 · ${charge.note}`;
            if (!charge.idemKey) return changePoints(charge.userId, charge.cost, 'refund', note);
            const result = await pass.refund(charge.passUserId, charge.idemKey, note);
            if (!result.duplicate) mirror(charge.userId, charge.cost, 'refund', note, result.balance);
        },

        async adjust(userId, delta, note) {
            if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1_000_000) {
                throw httpError({ status: 400, code: 'BAD_REQUEST', message: '调整积分必须是非零整数' });
            }
            const text = note || (delta > 0 ? '管理员加积分' : '管理员扣积分');
            if (!pass) return changePoints(userId, delta, 'adjust', text);
            const passUserId = passUserIdOf(userId);
            const idemKey = newIdemKey('xjadm');
            let result;
            try {
                result = delta > 0 ? await pass.grant(passUserId, delta, idemKey, text) : await pass.consume(passUserId, -delta, idemKey, text);
            } catch (error) {
                if (error.code === 'INSUFFICIENT_POINTS') throw httpError({ status: 400, code: 'BAD_REQUEST', message: `积分不够扣：当前 ${error.remote?.balance ?? 0}` });
                throw error;
            }
            mirror(userId, delta, 'adjust', text, result.balance);
            return result.balance;
        },

        // idemKey：同一来源（比如同一张兑换码）只入账一次
        async credit(userId, points, type, note, idemKey) {
            if (!pass) return changePoints(userId, points, type, note);
            const result = await pass.grant(passUserIdOf(userId), points, idemKey || newIdemKey('xjc'), note);
            if (!result.duplicate) mirror(userId, points, type, note, result.balance);
            return result.balance;
        },

        async ledger(userId, limit = 50) {
            if (!pass) {
                return db.prepare('SELECT id, type, points, balance_after AS balanceAfter, note, created_at AS createdAt FROM point_ledger WHERE user_id = ? ORDER BY id DESC LIMIT ?')
                    .all(userId, limit).map(row => ({ ...row }));
            }
            const { items, balance } = await pass.ledger(passUserIdOf(userId));
            db.prepare('UPDATE users SET points = ? WHERE id = ?').run(balance, userId);
            return items.slice(0, limit).map(item => ({ id: item.id, type: item.type, points: item.delta, balanceAfter: item.balanceAfter, note: item.note, createdAt: item.createdAt }));
        },

        // 通行证模式下余额以通行证为准（用户可能刚在通行证充过值）；连不上时用本地缓存
        async withFreshBalance(user) {
            if (!pass || !user?.passUserId) return user;
            try {
                const { balance } = await pass.getUser(user.passUserId);
                db.prepare('UPDATE users SET points = ? WHERE id = ?').run(balance, user.id);
                return { ...user, points: balance };
            } catch (error) {
                console.warn('读取通行证余额失败', error.message);
                return user;
            }
        },

        /**
         * 单点登录回来：按通行证用户 ID 找本地账号；没关联过就按邮箱找老账号并迁移；都没有就新建。返回会话令牌。
         */
        async signInWithPass(passUser) {
            let row = db.prepare('SELECT * FROM users WHERE pass_user_id = ?').get(passUser.id);
            if (!row) {
                const old = findByEmail(db, passUser.email);
                if (old && !old.pass_user_id) {
                    row = await migrateUser(old);
                    if (row.pass_user_id !== passUser.id) throw httpError({ status: 409, code: 'PASS_LINK_CONFLICT', message: '账号关联出错，请联系管理员' });
                } else if (old) {
                    throw httpError({ status: 409, code: 'PASS_LINK_CONFLICT', message: '这个邮箱已关联另一个通行证账号，请联系管理员' });
                } else {
                    const id = Number(db.prepare("INSERT INTO users (email, password_hash, role, pass_user_id) VALUES (?, '', 'user', ?)")
                        .run(passUser.email, passUser.id).lastInsertRowid);
                    row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
                }
            }
            if (row.disabled) throw disabledError();
            db.prepare('UPDATE users SET last_login_at = ?, points = COALESCE(?, points) WHERE id = ?')
                .run(now().toISOString(), Number.isInteger(passUser.balance) ? passUser.balance : null, row.id);
            return { user: this.getUser(row.id), token: createSession(row.id) };
        },

        // 启动时把还没关联的老账号全部迁到通行证；失败的下次启动或用户登录时再迁
        async migrateAll() {
            const rows = db.prepare("SELECT * FROM users WHERE pass_user_id IS NULL AND password_hash != ''").all();
            const results = [];
            for (const row of rows) {
                try {
                    const done = await migrateUser(row);
                    results.push({ email: row.email, ok: true, created: done.created, balance: done.points });
                } catch (error) {
                    results.push({ email: row.email, ok: false, error: error.message });
                }
            }
            return results;
        }
    };
}

function normalizeEmail(value) {
    const email = String(value || '').trim().toLowerCase();
    if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
        throw httpError({ status: 400, code: 'BAD_REQUEST', message: '请输入有效的邮箱地址' });
    }
    return email;
}

function validatePassword(value) {
    const password = String(value || '');
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
        throw httpError({ status: 400, code: 'BAD_REQUEST', message: `密码长度需要 ${PASSWORD_MIN}-${PASSWORD_MAX} 位` });
    }
    return password;
}

async function hashPassword(password) {
    const salt = randomBytes(16);
    const key = await scryptAsync(password, salt, 64, SCRYPT_COST);
    return ['scrypt', salt.toString('base64'), key.toString('base64')].join('$');
}

async function verifyPassword(password, stored) {
    const [scheme, salt, key] = String(stored || '').split('$');
    if (scheme !== 'scrypt' || !salt || !key) return false;
    const expected = Buffer.from(key, 'base64');
    const actual = await scryptAsync(password, Buffer.from(salt, 'base64'), expected.length, SCRYPT_COST);
    return timingSafeEqual(actual, expected);
}

function hashToken(token) {
    return createHash('sha256').update(String(token)).digest('hex');
}

function findByEmail(db, email) {
    return db.prepare('SELECT * FROM users WHERE email = ?').get(email);
}

function serializeUser(row) {
    return { id: row.id, email: row.email, role: row.role, points: row.points, disabled: Boolean(row.disabled), createdAt: row.created_at, lastLoginAt: row.last_login_at, passUserId: row.pass_user_id || null };
}

function passOnly(message = '已改用 Haowu 通行证登录') {
    return httpError({ status: 410, code: 'PASS_ONLY', message });
}

function emailTaken() {
    return httpError({ status: 409, code: 'EMAIL_TAKEN', message: '该邮箱已注册，请直接登录' });
}

function disabledError() {
    return httpError({ status: 403, code: 'ACCOUNT_DISABLED', message: '账号已被停用，请联系管理员' });
}

module.exports = { createAccounts, hashToken, ACTION_LABELS };
