// 测试辅助：注册第一个账号（管理员）并给之后的请求带上会话 Cookie；可顺便写入后台配置
export const MODEL = { apiUrl: 'https://model.example.test/v1/chat/completions', model: 'demo-model', apiKey: 'sk-test-key' };

export async function signIn(app, { email = 'admin@test.local', password = 'password123', model, amapKey, pricing } = {}) {
  const response = await app.fetch(jsonRequest('/api/auth/register', { email, password }));
  if (!response.ok) throw new Error(`注册失败：${await response.text()}`);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const fetch = (request, context) => {
    const headers = new Headers(request.headers);
    headers.set('cookie', cookie);
    return app.fetch(new Request(request, { headers, duplex: 'half' }), context);
  };
  const session = { ...app, fetch, cookie };
  if (model) await expectOk(fetch(jsonRequest('/api/admin/settings/model', model, 'PUT')));
  if (amapKey) await expectOk(fetch(jsonRequest('/api/admin/settings/amap', { amapKey }, 'PUT')));
  if (pricing) await expectOk(fetch(jsonRequest('/api/admin/settings/pricing', pricing, 'PUT')));
  return session;
}

export function jsonRequest(path, body, method = 'POST') {
  return new Request(`http://local.test${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

async function expectOk(pending) {
  const response = await pending;
  if (!response.ok) throw new Error(`请求失败：${await response.text()}`);
  return response;
}
