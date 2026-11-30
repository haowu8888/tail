'use strict';
const { createHash } = require('node:crypto');

function createSharedPlans(build) {
    const pending = new Map();
    return function run(input, options = {}) {
        options.signal?.throwIfAborted();
        const key = createHash('sha256').update(JSON.stringify(input)).digest('hex');
        let job = pending.get(key);
        if (!job) {
            job = { controller: new AbortController(), listeners: new Set() };
            pending.set(key, job);
            job.promise = Promise.resolve().then(() => build(input, {
                signal: job.controller.signal,
                onProgress: event => {
                    for (const listener of job.listeners) listener.onProgress?.(event);
                }
            })).finally(() => {
                if (pending.get(key) === job) pending.delete(key);
            });
        }
        return subscribe({ job, options, onEmpty: () => {
            if (pending.get(key) === job) pending.delete(key);
            job.controller.abort();
        } });
    };
}

function subscribe({ job, options, onEmpty }) {
    return new Promise((resolve, reject) => {
        const listener = { onProgress: options.onProgress };
        const cleanup = () => {
            options.signal?.removeEventListener('abort', abort);
            job.listeners.delete(listener);
        };
        const abort = () => {
            cleanup();
            reject(options.signal.reason);
            if (!job.listeners.size) onEmpty();
        };
        job.listeners.add(listener);
        options.signal?.addEventListener('abort', abort, { once: true });
        job.promise.then(
            value => { cleanup(); resolve(structuredClone(value)); },
            error => { cleanup(); reject(error); }
        );
    });
}

module.exports = { createSharedPlans };
