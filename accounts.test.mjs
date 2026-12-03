import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { signIn, jsonRequest, MODEL } from './test-session.mjs';

const require = createRequire(import.meta.url);
const { createApp } = require('./src/server/app.cjs');
const { clientIp } = require('./src/server/session.cjs');
const SPOTS = ['上午', '下午', '晚上'].map((period, index) => ({ day: '第1天', period, name: `景点${index}`, lat: 30, lng: 104 }));
const PRICING = { welcome: 3, plan: 2, ideas: 1, spot: 1, tips: 0 };

function withCookie(app, cookie) {
  return request => {
    const headers = new Headers(request.headers);
    headers.set('cookie', cookie);
    return app.fetch(new Request(request, { headers, duplex: 'half' }));
  };
}

async function register(app, email, password = 'password123') {
  const response = await app.fetch(jsonRequest('/api/auth/register', { email, password }));
  return { response, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

const me = async fetch => (await (await fetch(new Request('http://local.test/api/auth/me'))).json()).user;

test('first account becomes the only admin; later accounts are users with welcome points', async () => {
  const app = createApp({});
  assert.equal((await (await app.fetch(new Request('http://local.test/api/auth/me'))).json()).needsAdmin, true);
  const admin = await register(app, 'Boss@Example.com');
  assert.equal(admin.body.user.role, 'admin');
  assert.equal(admin.body.user.email, 'boss@example.com');
  assert.match(admin.response.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  const user = await register(app, 'user@example.com');
  assert.equal(user.body.user.role, 'user');
  assert.equal(user.body.user.points, 10);
  assert.equal((await register(app, 'user@example.com')).response.status, 409);
  assert.equal((await register(app, 'short@example.com', '123')).response.status, 400);
  // 普通用户进不了后台
  assert.equal((await withCookie(app, user.cookie)(new Request('http://local.test/api/admin/users'))).status, 403);
  assert.equal((await app.fetch(new Request('http://local.test/api/admin/users'))).status, 401);
});

test('login, logout, wrong password and closed registration', async () => {
  const app = createApp({});
  const admin = await signIn(app);
  await register(admin, 'user@example.com');
  const wrong = await admin.fetch(jsonRequest('/api/auth/login', { email: 'user@example.com', password: 'nope-nope' }));
  assert.equal(wrong.status, 401);
  const login = await admin.fetch(jsonRequest('/api/auth/login', { email: 'USER@example.com', password: 'password123' }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const fetch = withCookie(app, cookie);
  assert.equal((await me(fetch)).email, 'user@example.com');
  const logout = await fetch(jsonRequest('/api/auth/logout', {}));
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(await me(fetch), null);
  await admin.fetch(jsonRequest('/api/admin/settings/site', { allowRegister: false, buyUrl: '' }, 'PUT'));
  const closed = await register(admin, 'late@example.com');
  assert.equal(closed.response.status, 403);
});

test('paid actions charge points, refund failures and reject when the balance is short', async () => {
  let fail = false;
  const provider = { completeJSON: async prompt => {
    if (String(prompt).includes('人均花费')) return { spots: [] };
    if (fail) throw Object.assign(new Error('模型挂了'), { status: 502, code: 'AI_FAILED' });
    return SPOTS;
  } };
  const app = createApp({ config: { cacheTtlMs: 0 }, provider, providerFactory: () => provider });
  const admin = await signIn(app, { model: MODEL, pricing: PRICING });
  const { cookie } = await register(admin, 'user@example.com');
  const fetch = withCookie(app, cookie);
  const plan = () => fetch(jsonRequest('/api/plan', { dest: '成都', days: 1 }));
  assert.equal((await plan()).status, 200);
  assert.equal((await me(fetch)).points, 1);
  fail = true;
  await admin.fetch(jsonRequest('/api/admin/settings/pricing', { ...PRICING, plan: 1 }, 'PUT'));
  assert.equal((await plan()).status, 502);
  assert.equal((await me(fetch)).points, 1);
  fail = false;
  await admin.fetch(jsonRequest('/api/admin/settings/pricing', PRICING, 'PUT'));
  const short = await plan();
  assert.equal(short.status, 402);
  assert.equal((await short.json()).error.code, 'INSUFFICIENT_POINTS');
  const ledger = (await (await fetch(new Request('http://local.test/api/me/ledger'))).json()).items;
  assert.deepEqual(ledger.map(item => [item.type, item.points]), [['refund', 1], ['consume', -1], ['consume', -2], ['grant', 3]]);
  assert.equal((await admin.fetch(new Request('http://local.test/api/plan', { method: 'POST', body: '{}' }))).status, 400);
  assert.equal((await withCookie(app, '')(jsonRequest('/api/plan', { dest: '成都', days: 1 }))).status, 401);
});

test('admin adjusts points, resets passwords and disables users', async () => {
  const app = createApp({});
  const admin = await signIn(app);
  const { body, cookie } = await register(admin, 'user@example.com');
  const id = body.user.id;
  const adjust = await admin.fetch(jsonRequest(`/api/admin/users/${id}/points`, { delta: 5, note: '活动奖励' }));
  assert.deepEqual(await adjust.json(), { balance: 15 });
  assert.equal((await admin.fetch(jsonRequest(`/api/admin/users/${id}/points`, { delta: -99 }))).status, 400);
  const users = await (await admin.fetch(new Request('http://local.test/api/admin/users?q=USER'))).json();
  assert.deepEqual(users.items.map(user => user.email), ['user@example.com']);
  const ledger = await (await admin.fetch(new Request(`http://local.test/api/admin/ledger?userId=${id}`))).json();
  assert.equal(ledger.items[0].note, '活动奖励');
  await admin.fetch(jsonRequest(`/api/admin/users/${id}/password`, { password: 'newpassword1' }));
  assert.equal(await me(withCookie(app, cookie)), null);
  assert.equal((await admin.fetch(jsonRequest('/api/auth/login', { email: 'user@example.com', password: 'newpassword1' }))).status, 200);
  await admin.fetch(jsonRequest(`/api/admin/users/${id}/disable`, { disabled: true }));
  const blocked = await admin.fetch(jsonRequest('/api/auth/login', { email: 'user@example.com', password: 'newpassword1' }));
  assert.equal((await blocked.json()).error.code, 'ACCOUNT_DISABLED');
  const self = (await me(admin.fetch)).id;
  assert.equal((await admin.fetch(jsonRequest(`/api/admin/users/${self}/disable`, { disabled: true }))).status, 400);
  const summary = await (await admin.fetch(new Request('http://local.test/api/admin/summary'))).json();
  assert.equal(summary.users, 2);
  assert.equal(summary.modelReady, false);
});

test('redeem codes are shown once, credit once and can be voided', async () => {
  const app = createApp({});
  const admin = await signIn(app);
  const { codes } = await (await admin.fetch(jsonRequest('/api/admin/redeem', { points: 20, count: 2, note: '首批' }))).json();
  assert.equal(codes.length, 2);
  assert.match(codes[0], /^XJ-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const listed = (await (await admin.fetch(new Request('http://local.test/api/admin/redeem'))).json()).items;
  assert.equal(JSON.stringify(listed).includes(codes[0]), false);
  const { cookie } = await register(admin, 'user@example.com');
  const fetch = withCookie(app, cookie);
  const redeemed = await fetch(jsonRequest('/api/me/redeem', { code: codes[0].toLowerCase().replaceAll('-', ' ') }));
  assert.deepEqual(await redeemed.json(), { points: 20, balance: 30 });
  assert.equal((await fetch(jsonRequest('/api/me/redeem', { code: codes[0] }))).status, 400);
  const second = listed.find(item => codes[1].endsWith(item.tail));
  await admin.fetch(jsonRequest(`/api/admin/redeem/${second.id}/void`, {}));
  const voided = await fetch(jsonRequest('/api/me/redeem', { code: codes[1] }));
  assert.equal((await voided.json()).error.message, '兑换码无效');
});

test('settings expose only key tails; config tells the page prices and readiness', async () => {
  const admin = await signIn(createApp({}), { model: MODEL, amapKey: 'amapkey123456' });
  const described = await (await admin.fetch(new Request('http://local.test/api/admin/settings'))).json();
  assert.equal(described.amap.keyTail, '3456');
  assert.equal(JSON.stringify(described).includes('amapkey123456'), false);
  const config = await (await admin.fetch(new Request('http://local.test/api/config'))).json();
  assert.equal(config.modelReady, true);
  assert.equal(config.amap, true);
  assert.deepEqual(config.pricing, { plan: 1, ideas: 1, spot: 1, tips: 0 });
});

test('cross-site writes are rejected and proxy IPs are trusted only from private peers', async () => {
  const app = createApp({});
  const request = new Request('http://local.test/api/auth/register', {
    method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}'
  });
  assert.equal((await app.fetch(request)).status, 403);
  const forwarded = new Request('http://local.test/', { headers: { 'x-real-ip': '8.8.8.8' } });
  assert.equal(clientIp(forwarded, { remoteAddress: '172.18.0.1' }, { trustProxy: true }), '8.8.8.8');
  assert.equal(clientIp(forwarded, { remoteAddress: '1.2.3.4' }, { trustProxy: true }), '1.2.3.4');
  assert.equal(clientIp(forwarded, { remoteAddress: '172.18.0.1' }, { trustProxy: false }), '172.18.0.1');
});

test('shop link saves separately from the register switch and shows in page config', async () => {
  const admin = await signIn(createApp({}));
  await admin.fetch(jsonRequest('/api/admin/settings/site', { allowRegister: false }, 'PUT'));
  const saved = await admin.fetch(jsonRequest('/api/admin/settings/site', { buyUrl: ' https://shop.example.com/item/1 ' }, 'PUT'));
  assert.deepEqual((await saved.json()).site, { allowRegister: false, buyUrl: 'https://shop.example.com/item/1' });
  const config = await (await admin.fetch(new Request('http://local.test/api/config'))).json();
  assert.equal(config.buyUrl, 'https://shop.example.com/item/1');
  const bad = await admin.fetch(jsonRequest('/api/admin/settings/site', { buyUrl: 'javascript:alert(1)' }, 'PUT'));
  assert.equal(bad.status, 400);
  const cleared = await admin.fetch(jsonRequest('/api/admin/settings/site', { buyUrl: '' }, 'PUT'));
  assert.deepEqual((await cleared.json()).site, { allowRegister: false, buyUrl: '' });
});

test('plan cost scales with the number of days', async () => {
  const spots = [1, 2, 3].flatMap(day => ['上午', '下午', '晚上'].map((period, index) => ({ day: `第${day}天`, period, name: `景点${day}-${index}`, lat: 30, lng: 104 })));
  const provider = { completeJSON: async prompt => (String(prompt).includes('人均花费') ? { spots: [] } : spots) };
  const app = createApp({ config: { cacheTtlMs: 0 }, provider, providerFactory: () => provider });
  const admin = await signIn(app, { model: MODEL, pricing: { welcome: 4, plan: 1, ideas: 1, spot: 1, tips: 0 } });
  const { cookie } = await register(admin, 'user@example.com');
  const fetch = withCookie(app, cookie);
  assert.equal((await fetch(jsonRequest('/api/plan', { dest: '成都', days: 3 }))).status, 200);
  const [entry] = (await (await fetch(new Request('http://local.test/api/me/ledger'))).json()).items;
  assert.deepEqual([entry.points, entry.balanceAfter, entry.note], [-3, 1, '生成行程：成都 3 天']);
  const short = await fetch(jsonRequest('/api/plan', { dest: '成都', days: 2 }));
  assert.equal(short.status, 402);
  assert.equal((await short.json()).error.message, '积分不足：生成 2 天行程需要 2 积分，当前 1');
});
