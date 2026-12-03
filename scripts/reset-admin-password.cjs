'use strict';

// 管理员忘记密码时在服务器上运行：npm run admin:reset-password -- 新密码
const path = require('node:path');
const { loadConfig } = require('../src/server/config.cjs');
const { openDatabase } = require('../src/server/db.cjs');
const { createAccounts } = require('../src/server/accounts.cjs');
const { createSettingsStore } = require('../src/server/settings-store.cjs');

async function main() {
    const password = process.argv[2] || process.env.NEW_PASSWORD;
    if (!password) throw new Error('用法：npm run admin:reset-password -- <新密码>');
    const config = loadConfig(process.env);
    const file = config.databasePath || path.join(config.dataDir || path.join(__dirname, '..', 'data'), 'app.sqlite');
    const db = openDatabase(file);
    const admin = db.prepare("SELECT id, email FROM users WHERE role = 'admin'").get();
    if (!admin) throw new Error('还没有管理员，请先在网页上注册第一个账号');
    await createAccounts({ db, settings: createSettingsStore({ db }) }).setPassword(admin.id, password);
    db.close();
    console.log(`已重置管理员 ${admin.email} 的密码，所有设备已退出登录`);
}

main().catch(error => {
    console.error(error.message);
    process.exit(1);
});
