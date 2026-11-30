'use strict';

const { loadConfig } = require('./src/server/config.cjs');
const { createProvider } = require('./src/server/provider.cjs');
const { createApp } = require('./src/server/app.cjs');

const config = loadConfig(process.env);
const provider = createProvider(config);
const app = createApp({ config, provider });

const server = app.listen(config.port, () => {
    console.log(`寻境服务已启动：http://127.0.0.1:${config.port}`);
});

function shutdown() {
    server.close(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
