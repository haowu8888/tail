'use strict';

function httpError({ status, code, message, details = {} }) {
    return Object.assign(new Error(message), { status, code, details });
}

function errorBody(error) {
    return {
        error: {
            code: error.code || 'INTERNAL_ERROR',
            message: error.message,
            details: error.details || {}
        }
    };
}

function json(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8' }
    });
}

function errorResponse(error) {
    return json(errorBody(error), error.status || 500);
}

module.exports = { httpError, errorBody, json, errorResponse };
