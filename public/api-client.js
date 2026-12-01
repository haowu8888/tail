(function (root) {
  'use strict';
  let getModelConfig = () => undefined;
  let getSourceConfig = () => undefined;

  function apiError(data, status) {
    const error = new Error(data?.error?.message || `请求失败：${status}`);
    error.code = data?.error?.code || 'REQUEST_FAILED';
    error.details = data?.error?.details || {};
    return error;
  }

  // 浏览器 fetch 只在连不上服务时抛错（如服务未启动），换成能看懂的提示
  async function send(url, options) {
    try {
      return await fetch(url, options);
    } catch (error) {
      throw Object.assign(new Error('连接不到寻境服务，请确认服务已启动（start.cmd）后刷新页面'), { code: 'SERVER_UNREACHABLE', cause: error });
    }
  }

  async function requestJSON(url, options) {
    const response = await send(url, options);
    const data = await response.json();
    if (!response.ok) throw apiError(data, response.status);
    return data;
  }

  function postOptions(payload, modelConfig = getModelConfig()) {
    return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload, modelConfig, sourceConfig: getSourceConfig() }) };
  }

  async function streamPlan(input, handlers = {}) {
    const response = await send('/api/plan/stream', postOptions(input));
    if (!response.ok) throw apiError(await response.json(), response.status);
    if (!response.body) throw new Error('服务没有返回行程响应流');
    await readEvents(response.body, handlers);
  }

  async function readEvents(body, handlers) {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) throw new Error('行程响应中断：未收到完整结果，请重试');
        buffer += decoder.decode(value, { stream: true });
        const parsed = consumeEvents(buffer, handlers);
        if (parsed.finished) return;
        buffer = parsed.buffer;
      }
    } finally {
      try { await reader.cancel(); } finally { reader.releaseLock(); }
    }
  }

  function consumeEvents(buffer, handlers) {
    let remainder = buffer;
    let separator = remainder.match(/\r?\n\r?\n/);
    while (separator) {
      const event = parseEvent(remainder.slice(0, separator.index));
      remainder = remainder.slice(separator.index + separator[0].length);
      if (event && dispatchEvent(event, handlers)) return { finished: true };
      separator = remainder.match(/\r?\n\r?\n/);
    }
    return { finished: false, buffer: remainder };
  }

  function parseEvent(chunk) {
    const lines = chunk.split(/\r?\n/);
    const data = lines.filter(line => line.startsWith('data:'));
    if (!data.length) return null;
    const type = lines.find(line => line.startsWith('event:'));
    return {
      type: type ? type.slice('event:'.length).trim() : 'message',
      data: JSON.parse(data.map(line => line.slice('data:'.length).replace(/^ /, '')).join('\n'))
    };
  }

  function dispatchEvent(event, handlers) {
    if (event.type === 'error') throw apiError(event.data, 'STREAM_ERROR');
    if (event.type === 'result' && !event.data?.trip) throw new Error('行程结果缺少 trip 数据');
    handlers[event.type]?.(event.data);
    return event.type === 'result';
  }

  root.ApiClient = {
    configure: (getter, sourceGetter = getSourceConfig) => { getModelConfig = getter; getSourceConfig = sourceGetter; },
    config: () => requestJSON('/api/config'),
    test: () => requestJSON('/api/test', postOptions({})),
    models: connection => requestJSON('/api/models', postOptions({}, connection)),
    plan: input => requestJSON('/api/plan', postOptions(input)),
    tips: input => requestJSON('/api/spot-tips', postOptions(input)),
    spot: input => requestJSON('/api/spot', postOptions(input)),
    legs: input => requestJSON('/api/legs', postOptions(input)),
    weather: input => requestJSON('/api/weather', postOptions(input)),
    ideas: input => requestJSON('/api/ideas', postOptions(input)),
    share: trip => requestJSON('/api/share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trip }) }),
    loadShare: id => requestJSON(`/api/share/${encodeURIComponent(id)}`),
    hasAmapKey: () => Boolean(getSourceConfig()?.amapKey),
    streamPlan
  };
})(window);
