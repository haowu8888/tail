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
});

function shutdown() {
    server.close(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
