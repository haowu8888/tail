import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { jsonRequest } from './test-session.mjs';

const require = createRequire(import.meta.url);
const { createApp } = require('./src/server/app.cjs');

const PASS = 'https://pass.test';
const CONFIG = { passUrl: PASS, passClientId: 'xunjing', passClientSecret: 's3cret', publicUrl: 'https://trip.test' };
const AUTH = `Basic ${Buffer.from('xunjing:s3cret').toString('base64')}`;

// 假的 Haowu 通行证：只实现寻境用到的应用接口，行为与真服务一致（idemKey 幂等、余额不足 402）
function fakePass() {
  const users = [];
  const wallet = new Map();
  const ledger = [];
  const idem = new Map();
  const codes = new Map();
  const state = { users, wallet, ledger, codes, calls: [] };
  const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const fail = (status, code, message, extra = {}) => reply(status, { error: { code, message, ...extra } });
  const userOut = u => ({ id: u.id, email: u.email, displayName: '', role: 'user', status: 'active', emailVerified: true });
  function change(userId, delta, type, idemKey, note) {
    if (idemKey && idem.has(idemKey)) return { balance: wallet.get(userId) || 0, duplicate: true };
    const next = (wallet.get(userId) || 0) + delta;
    if (next < 0) return { error: fail(402, 'INSUFFICIENT_POINTS', '余额不足', { balance: wallet.get(userId) || 0, need: -delta }) };
    wallet.set(userId, next);
    const row = { id: ledger.length + 1, userId, type, delta, balanceAfter: next, note, createdAt: new Date().toISOString(), idemKey };
    ledger.push(row);
    if (idemKey) idem.set(idemKey, row);
    return { balance: next, duplicate: false };
  }
  state.addUser = (email, balance = 0) => {
    const u = { id: 100 + users.length, email };
    users.push(u);
    if (balance) change(u.id, balance, 'grant', null, '');
    return u;
  };
  state.fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    const body = init.body ? JSON.parse(init.body) : {};
    state.calls.push(`${init.method} ${pathname}`);
    if (init.headers.authorization !== AUTH) return fail(401, 'APP_AUTH_FAILED', '应用凭据不对');
    const byId = id => users.find(u => u.id === Number(id));
    let m;
    if (pathname === '/oauth/token') {
      const u = codes.get(body.code);
      if (!u || body.redirect_uri !== 'https://trip.test/auth/callback') return fail(400, 'OAUTH_CODE_INVALID', '登录授权码无效或已过期');
      codes.delete(body.code);
      return reply(200, { user: userOut(u), balance: wallet.get(u.id) || 0 });
    }
    if ((m = pathname.match(/^\/api\/apps\/v1\/users\/(\d+)$/))) return reply(200, { user: userOut(byId(m[1])), balance: wallet.get(Number(m[1])) || 0 });
    if ((m = pathname.match(/^\/api\/apps\/v1\/users\/(\d+)\/ledger$/))) {
      const id = Number(m[1]);
      return reply(200, { items: ledger.filter(r => r.userId === id).reverse(), balance: wallet.get(id) || 0 });
    }
    if (pathname === '/api/apps/v1/users/import') {
      let u = users.find(x => x.email === body.email);
      const created = !u;
      if (!u) u = state.addUser(body.email);
      const r = body.balance > 0 ? change(u.id, body.balance, 'grant', body.idemKey, '迁移') : { balance: wallet.get(u.id) || 0 };
      return reply(200, { user: userOut(u), created, balance: r.balance });
    }
    const ops = {
      '/api/apps/v1/wallet/consume': () => change(body.userId, -body.amount, 'consume', body.idemKey, body.note),
      '/api/apps/v1/wallet/grant': () => change(body.userId, body.amount, 'grant', body.idemKey, body.note),
      '/api/apps/v1/wallet/refund': () => {
        const orig = idem.get(body.idemKey);
        if (!orig) return { error: fail(404, 'CONSUME_NOT_FOUND', '找不到这笔扣费') };
        return change(orig.userId, -orig.delta, 'refund', `refund:${body.idemKey}`, body.note);
      }
    };
    if (ops[pathname]) {
      const r = ops[pathname]();
      return r.error || reply(200, r);
    }
    return fail(404, 'NOT_FOUND', pathname);
  };
  return state;
}

function client(app) {
  let cookie = '';
  return {
    get cookie() { return cookie; },
    async send(request) {
      const headers = new Headers(request.headers);
      if (cookie) headers.set('cookie', cookie);
      const response = await app.fetch(new Request(request, { headers, duplex: 'half' }));
      for (const set of response.headers.getSetCookie()) {
        const pair = set.split(';')[0];
        if (pair.startsWith('xj_session=')) cookie = pair.endsWith('=') ? '' : pair;
      }
      return response;
    },
    get(path, extraCookie) {
      const headers = extraCookie ? { cookie: [cookie, extraCookie].filter(Boolean).join('; ') } : {};
      return this.send(new Request(`http://local.test${path}`, { headers }));
    }
  };
}

async function passLogin(app, pass, email) {
  const c = client(app);
  const start = await c.get('/auth/login?return=/?from=x');
  assert.equal(start.status, 302);
  const location = new URL(start.headers.get('location'));
  assert.equal(location.origin + location.pathname, `${PASS}/oauth/authorize`);
  assert.equal(location.searchParams.get('redirect_uri'), 'https://trip.test/auth/callback');
  const stateCookie = start.headers.get('set-cookie').split(';')[0];
  const user = pass.users.find(u => u.email === email) || pass.addUser(email);
  pass.codes.set(`code-${email}`, user);
  const back = await c.get(`/auth/callback?code=code-${email}&state=${location.searchParams.get('state')}`, stateCookie);
  return { c, back, passUser: user };
}

const me = async c => (await (await c.get('/api/auth/me')).json()).user;

test('接通行证：老账号启动时迁移，单点登录回来关联原账号，余额以通行证为准', async () => {
  const pass = fakePass();
  const app = createApp({ config: CONFIG, passFetchImpl: pass.fetch });
  app.db.prepare("INSERT INTO users (email, password_hash, role, points) VALUES ('trip@haowu.fun', 'scrypt$c2FsdA==$a2V5', 'admin', 10)").run();
  app.db.prepare("INSERT INTO users (email, password_hash, role, points) VALUES ('1@haowu.fun', 'scrypt$c2FsdA==$a2V5', 'user', 0)").run();

  const results = await app.accounts.migrateAll();
  assert.deepEqual(results.map(r => [r.email, r.ok, r.balance]), [['trip@haowu.fun', true, 10], ['1@haowu.fun', true, 0]]);
  assert.deepEqual(await app.accounts.migrateAll(), [], '迁过的不再迁');
  assert.equal(pass.wallet.get(pass.users[0].id), 10);

  const config = await (await app.fetch(new Request('http://local.test/api/config'))).json();
  assert.equal(config.pass.centerUrl, 'https://pass.test/');
  const local = await app.fetch(jsonRequest('/api/auth/login', { email: 'trip@haowu.fun', password: 'password123' }));
  assert.equal(local.status, 410);

  const { c, back } = await passLogin(app, pass, 'trip@haowu.fun');
  assert.equal(back.status, 302);
  assert.equal(back.headers.get('location'), '/?from=x');
  const user = await me(c);
  assert.equal(user.email, 'trip@haowu.fun');
  assert.equal(user.role, 'admin', '原来的管理员还是管理员');
  assert.equal(user.points, 10);

  // 用户在通行证充了值，回到寻境刷新就看到新余额
  pass.wallet.set(pass.users[0].id, 25);
  assert.equal((await me(c)).points, 25);
});

test('接通行证：state 不对拒绝，新用户自动建号，停用的进不来', async () => {
  const pass = fakePass();
  const app = createApp({ config: CONFIG, passFetchImpl: pass.fetch });
  const c = client(app);
  const start = await c.get('/auth/login?return=//evil.test');
  const stateCookie = start.headers.get('set-cookie').split(';')[0];
  const bad = await c.get('/auth/callback?code=x&state=wrong', stateCookie);
  assert.equal(bad.status, 302);
  assert.match(bad.headers.get('location'), /^\/\?loginError=/, '跳回本站，不跳外站');
  assert.equal(c.cookie, '');

  const { c: fresh, passUser } = await passLogin(app, pass, 'new@b.com');
  const user = await me(fresh);
  assert.equal(user.email, 'new@b.com');
  assert.equal(user.passUserId, passUser.id);
  assert.equal(user.role, 'user');

  app.db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(user.id);
  const again = await passLogin(app, pass, 'new@b.com');
  assert.match(decodeURIComponent(again.back.headers.get('location')), /账号已被停用/);
});

test('接通行证：扣费、余额不足、退回、后台调整都走通行证并记本地流水', async () => {
  const pass = fakePass();
  const app = createApp({ config: CONFIG, passFetchImpl: pass.fetch });
  app.db.prepare("INSERT INTO users (email, password_hash, role, points) VALUES ('trip@haowu.fun', 'scrypt$c2FsdA==$a2V5', 'admin', 3)").run();
  await app.accounts.migrateAll();
  const { c: admin } = await passLogin(app, pass, 'trip@haowu.fun');
  const adminUser = await me(admin);
  const pid = adminUser.passUserId;

  const charge = await app.accounts.charge(adminUser, 'plan', '成都 2 天', 2);
  assert.equal(pass.wallet.get(pid), 1);
  await assert.rejects(app.accounts.charge(adminUser, 'plan', '成都 3 天', 3), error => error.status === 402 && error.details.balance === 1);
  await app.accounts.refund(charge);
  await app.accounts.refund(charge);
  assert.equal(pass.wallet.get(pid), 3, '退回只退一次');

  const send = (path, body, method = 'POST') => admin.send(jsonRequest(path, body, method));
  assert.equal((await send('/api/me/redeem', { code: 'XJ-AAAA-BBBB-CCCC' })).status, 404, '兑换码在通行证里兑');
  assert.equal((await (await send(`/api/admin/users/${adminUser.id}/points`, { delta: -3, note: '测试' })).json()).balance, 0);
  assert.equal((await send(`/api/admin/users/${adminUser.id}/points`, { delta: -99, note: '测试' })).status, 400);
  assert.equal((await send(`/api/admin/users/${adminUser.id}/password`, { password: 'whatever123' })).status, 410);

  const ledger = (await (await admin.get('/api/me/ledger')).json()).items;
  assert.equal(ledger[0].points, -3);
  assert.equal(ledger[0].note, '测试');
  const local = app.db.prepare('SELECT type, points, balance_after FROM point_ledger ORDER BY id').all().map(r => [r.type, r.points, r.balance_after]);
  assert.deepEqual(local, [['consume', -2, 1], ['refund', 2, 3], ['adjust', -3, 0]]);
});

test('接通行证：多域名 PUBLIC_URLS 允许 tail 与 trip 各自以当前域名完成回调，拒绝未知 Host', async () => {
  const { loadConfig } = require('./src/server/config.cjs');
  const cfg = loadConfig({
    PUBLIC_URL: 'https://tail.haowu.fun',
    PUBLIC_URLS: 'https://tail.haowu.fun, https://trip.haowu.fun/',
    PASS_URL: PASS,
    PASS_CLIENT_ID: 'xunjing',
    PASS_CLIENT_SECRET: 's3cret'
  });
  assert.equal(cfg.publicUrl, 'https://tail.haowu.fun');
  assert.deepEqual(cfg.publicUrls, ['https://tail.haowu.fun', 'https://trip.haowu.fun']);

  const pass = fakePass();
  const app = createApp({ config: cfg, passFetchImpl: pass.fetch });

  const tailRes = await app.fetch(new Request('http://local.test/auth/login', {
    headers: { host: 'tail.haowu.fun', 'x-forwarded-proto': 'https' }
  }));
  assert.equal(tailRes.status, 302);
  assert.equal(new URL(tailRes.headers.get('location')).searchParams.get('redirect_uri'), 'https://tail.haowu.fun/auth/callback');

  const tripRes = await app.fetch(new Request('http://local.test/auth/login', {
    headers: { host: 'trip.haowu.fun', 'x-forwarded-proto': 'https' }
  }));
  assert.equal(tripRes.status, 302);
  assert.equal(new URL(tripRes.headers.get('location')).searchParams.get('redirect_uri'), 'https://trip.haowu.fun/auth/callback');

  const evilRes = await app.fetch(new Request('http://local.test/auth/login', {
    headers: { host: 'evil.example.com', 'x-forwarded-proto': 'https' }
  }));
  assert.equal(evilRes.status, 302);
  assert.equal(new URL(evilRes.headers.get('location')).searchParams.get('redirect_uri'), 'https://tail.haowu.fun/auth/callback');
});
