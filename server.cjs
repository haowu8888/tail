'use strict';

const path = require('node:path');
const { loadConfig } = require('./src/server/config.cjs');
const { createProvider } = require('./src/server/provider.cjs');
const { createApp } = require('./src/server/app.cjs');

const config = loadConfig(process.env);
const provider = createProvider(config);
const databasePath = config.databasePath || path.join(config.dataDir || path.join(__dirname, 'data'), 'app.sqlite');
const app = createApp({ config, provider, databasePath });

const server = app.listen(config.port, () => {
    console.log(`寻境服务已启动：http://127.0.0.1:${config.port}`);
    // 接了通行证：把还没关联的老账号迁过去（幂等，失败的下次启动或用户登录时再迁）
    if (app.accounts.passEnabled) {
        app.accounts.migrateAll().then(results => {
            if (results.length) console.log('迁移老账号到通行证', JSON.stringify(results));
        }).catch(error => console.error('迁移老账号失败', error.message));
    }
});

function shutdown() {
    server.close(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
