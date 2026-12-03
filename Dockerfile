FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY planner-core.js server.cjs ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
COPY README.md ./

# 用户、积分和后台配置存 SQLite（node:sqlite），数据目录挂载出去
ENV PORT=4174 \
    DATA_DIR=/app/data \
    NODE_ENV=production \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning
EXPOSE 4174

CMD ["node", "server.cjs"]
