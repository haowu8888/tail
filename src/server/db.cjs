'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
        points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        last_login_at TEXT
    );
    -- 全站只有一个管理员：第一个注册的账号；唯一索引兜底并发注册
    CREATE UNIQUE INDEX IF NOT EXISTS single_admin ON users(role) WHERE role = 'admin';

    CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS point_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('grant', 'consume', 'refund', 'adjust', 'redeem')),
        points INTEGER NOT NULL,
        balance_after INTEGER NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS point_ledger_user ON point_ledger(user_id, id);

    CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT ${NOW}
    );

    -- 兑换码只存哈希和尾号，明文只在生成时返回一次
    CREATE TABLE IF NOT EXISTS redeem_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code_hash TEXT NOT NULL UNIQUE,
        tail TEXT NOT NULL,
        points INTEGER NOT NULL CHECK (points > 0),
        note TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'used', 'void')),
        used_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        used_at TEXT,
        created_at TEXT NOT NULL DEFAULT ${NOW}
    );

    CREATE TABLE IF NOT EXISTS analytics_daily (
        day TEXT NOT NULL,
        event TEXT NOT NULL,
        path TEXT NOT NULL DEFAULT '/',
        count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, event, path)
    );

    -- 云端行程档案：按账号同步，跨设备可看
    CREATE TABLE IF NOT EXISTS user_trips (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        trip_id TEXT NOT NULL,
        title TEXT NOT NULL,
        dest TEXT NOT NULL,
        days INTEGER NOT NULL DEFAULT 1,
        trip_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT ${NOW},
        updated_at TEXT NOT NULL DEFAULT ${NOW},
        PRIMARY KEY (user_id, trip_id)
    );
    CREATE INDEX IF NOT EXISTS user_trips_updated ON user_trips(user_id, updated_at DESC);

    -- 分享短链接索引：避免 /sitemap.xml 与 /guides 每次全量扫盘
    CREATE TABLE IF NOT EXISTS share_index (
        id TEXT PRIMARY KEY,
        dest TEXT NOT NULL,
        title TEXT NOT NULL,
        days INTEGER NOT NULL DEFAULT 1,
        spot_count INTEGER NOT NULL DEFAULT 0,
        theme TEXT NOT NULL DEFAULT '',
        is_public INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL DEFAULT ${NOW}
    );
    CREATE INDEX IF NOT EXISTS share_index_public ON share_index(is_public, updated_at DESC);

    -- AI / 高德服务调用每日指标（次数、失败、耗时、备用模型降级）
    CREATE TABLE IF NOT EXISTS service_metrics_daily (
        day TEXT NOT NULL,
        service TEXT NOT NULL,
        calls INTEGER NOT NULL DEFAULT 0,
        errors INTEGER NOT NULL DEFAULT 0,
        total_ms INTEGER NOT NULL DEFAULT 0,
        fallbacks INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, service)
    );
`;

// file 为空时用内存库（测试），服务端由 server.cjs 传入 data/app.sqlite
function openDatabase(file = ':memory:') {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    db.exec(SCHEMA);
    // 接入 Haowu 通行证后，本地用户关联通行证用户；users.points 变成通行证余额的缓存
    if (!db.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'pass_user_id')) {
        db.exec('ALTER TABLE users ADD COLUMN pass_user_id INTEGER');
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_pass_user ON users(pass_user_id) WHERE pass_user_id IS NOT NULL');
    }
    return db;
}

const depth = new WeakMap();

// 可嵌套：内层直接并入外层事务
function transaction(db, fn) {
    if (depth.get(db)) return fn();
    depth.set(db, 1);
    try {
        return runTransaction(db, fn);
    } finally {
        depth.delete(db);
    }
}

function runTransaction(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const result = fn();
        db.exec('COMMIT');
        return result;
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}

module.exports = { openDatabase, transaction };
