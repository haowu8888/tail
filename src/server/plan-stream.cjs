'use strict';

const { errorBody } = require('./http-errors.cjs');
const encoder = new TextEncoder();

function createPlanStream({ input, buildTrip, signal }) {
    const cancellation = new AbortController();
    const streamSignal = signal
        ? AbortSignal.any([signal, cancellation.signal])
        : cancellation.signal;
    const body = new ReadableStream({
        start(controller) {
            void runPlanStream({ input, buildTrip, signal: streamSignal, controller })
                .catch(error => controller.error(error));
        },
        cancel(reason) {
            cancellation.abort(reason);
        }
    });
    return new Response(body, {
        headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
            'x-accel-buffering': 'no'
        }
    });
}

async function runPlanStream({ input, buildTrip, signal, controller }) {
    const abort = () => controller.error(signal.reason);
    const emit = (event, data) => {
        signal.throwIfAborted();
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
        emit('progress', { step: 'plan', message: '规划完整行程' });
        const trip = await buildTrip(input, {
            signal,
            onProgress: event => emit('progress', event)
        });
        emit('result', { trip });
    } catch (error) {
        if (!signal.aborted) emit('error', errorBody(error));
    } finally {
        signal.removeEventListener('abort', abort);
        if (!signal.aborted) controller.close();
    }
}

module.exports = { createPlanStream };
