(function (root) {
  'use strict';
  // 后台是否配置了高德 Key，由 /api/config 告知
  let amapReady = false;
  // 这些接口按次扣积分，结束后通知页面刷新余额
  const PAID = new Set(['/api/plan', '/api/plan/stream', '/api/ideas', '/api/spot', '/api/spot-tips']);

  function apiError(data, status) {
    const error = new Error(data?.error?.message || `请求失败：${status}`);
    error.code = data?.error?.code || 'REQUEST_FAILED';
    error.details = data?.error?.details || {};
    return error;
  }

  // 浏览器 fetch 只在连不上服务时抛错（如服务未启动），换成能看懂的提示
  // 401 时让账号模块弹出登录框
  async function send(url, options) {
    let response;
    try {
      response = await fetch(url, options);
    } catch (error) {
      throw Object.assign(new Error('连接不到寻境服务，请检查网络后刷新页面（本机运行时确认 start.cmd 已启动）'), { code: 'SERVER_UNREACHABLE', cause: error });
    } finally {
      if (PAID.has(url)) notify('xunjing:points');
    }
    if (response.status === 401) notify('xunjing:auth-required');
    // 积分不够时弹出账号窗口（接通行证时有去通行证购买的入口）
    if (response.status === 402) notify('xunjing:insufficient');
    return response;
  }

  function notify(type) {
    if (typeof root.dispatchEvent === 'function' && typeof CustomEvent === 'function') root.dispatchEvent(new CustomEvent(type));
  }

  async function requestJSON(url, options) {
    const response = await send(url, options);
    const data = await response.json();
    if (!response.ok) throw apiError(data, response.status);
    return data;
  }

  function postOptions(payload, method = 'POST') {
    return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) };
  }

  async function streamPlan(input, handlers = {}) {
    const response = await send('/api/plan/stream', postOptions(input));
    if (!response.ok) throw apiError(await response.json(), response.status);
    if (!response.body) throw new Error('服务没有返回行程响应流');
    try {
      await readEvents(response.body, handlers);
    } finally {
      notify('xunjing:points');
    }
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
    config: async () => {
      const config = await requestJSON('/api/config');
      amapReady = Boolean(config.amap);
      return config;
    },
    get: url => requestJSON(url),
    post: (url, payload = {}) => requestJSON(url, postOptions(payload)),
    put: (url, payload = {}) => requestJSON(url, postOptions(payload, 'PUT')),
    plan: input => requestJSON('/api/plan', postOptions(input)),
    tips: input => requestJSON('/api/spot-tips', postOptions(input)),
    spot: input => requestJSON('/api/spot', postOptions(input)),
    legs: input => requestJSON('/api/legs', postOptions(input)),
    weather: input => requestJSON('/api/weather', postOptions(input)),
    reverseGeocode: input => requestJSON('/api/geocode/reverse', postOptions(input)),
    ideas: input => requestJSON('/api/ideas', postOptions(input)),
    share: trip => requestJSON('/api/share', postOptions({ trip })),
    loadShare: id => requestJSON(`/api/share/${encodeURIComponent(id)}`),
    hasAmapKey: () => amapReady,
    streamPlan
  };
})(window);
