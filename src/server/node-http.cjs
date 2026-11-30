'use strict';

const { createServer } = require('node:http');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { errorResponse } = require('./http-errors.cjs');

function createHttpServer(fetchHandler) {
    return createServer((request, response) => {
        void handleNodeRequest({ request, response, fetchHandler });
    });
}

async function handleNodeRequest({ request, response, fetchHandler }) {
    const cancellation = new AbortController();
    const abort = () => {
        if (!response.writableEnded) cancellation.abort();
    };
    request.once('aborted', abort);
    response.once('close', abort);
    try {
        const body = await readRequestBody(request);
        cancellation.signal.throwIfAborted();
        const result = await fetchHandler(new Request(`http://${request.headers.host}${request.url}`, {
            method: request.method,
            headers: request.headers,
            body: body.length ? body : undefined,
            signal: cancellation.signal
        }), { remoteAddress: request.socket.remoteAddress });
        await sendResponse({ result, response, signal: cancellation.signal });
    } catch (error) {
        await handleRequestError({ error, response, signal: cancellation.signal });
    } finally {
        request.removeListener('aborted', abort);
        response.removeListener('close', abort);
    }
}

async function sendResponse({ result, response, signal }) {
    if (signal.aborted) {
        await result.body?.cancel(signal.reason);
        return;
    }
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.flushHeaders();
    if (!result.body) return response.end();
    await pipeline(Readable.fromWeb(result.body), response, { signal });
}

async function handleRequestError({ error, response, signal }) {
    if (signal.aborted && response.destroyed) return;
    if (response.headersSent || response.destroyed) {
        response.destroy(error);
        return;
    }
    const result = errorResponse(error);
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(await result.text());
}

async function readRequestBody(request) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    return Buffer.concat(chunks);
}

module.exports = { createHttpServer };
