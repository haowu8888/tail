FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY planner-core.js server.cjs ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
COPY README.md ./

ENV PORT=4174
EXPOSE 4174

CMD ["node", "server.cjs"]
