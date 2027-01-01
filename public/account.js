(function (root) {
  'use strict';

  const $ = selector => document.querySelector(selector);
  const TYPE_LABELS = { grant: '赠送', welcome: '赠送', recharge: '充值', consume: '消耗', refund: '退回', adjust: '调整', redeem: '兑换' };
  const PRICE_LABELS = { plan: '生成行程', refine: '微调行程', ideas: '推荐去哪玩', spot: '替换景点', tips: '游玩参考' };
  const ADMIN_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3.5v5.5c0 4.6-3 7.9-7 9-4-1.1-7-4.4-7-9V6.5L12 3z"/><path d="M9.5 12l1.8 1.8 3.5-3.8"/></svg>';
  const POINTS_ICON = '<svg class="points-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5l1.3 3.2 3.2 1.3-3.2 1.3L12 16.5l-1.3-3.2L7.5 12l3.2-1.3z"/></svg>';
  const state = { user: null, config: null, needsAdmin: false, mode: 'login' };
  let api;

  async function init(options) {
    api = options.api;
    bind();
    root.addEventListener('xunjing:auth-required', () => {
      if (state.user) refresh();
      else openAuth('login', '登录后才能使用 AI 规划，第一次用请先注册。');
    });
    root.addEventListener('xunjing:points', () => { if (state.user) refresh(); });
    root.addEventListener('xunjing:insufficient', () => openAccount(passMode()
      ? '积分不够了：去 Haowu 通行证购买积分或兑换兑换码。'
      : '积分不够了：请联系管理员加积分。'));
    try {
      state.config = await api.config();
    } catch (error) {
      console.warn('读取站点配置失败', error);
    }
    await refresh();
    // 通行证登录失败会带着 loginError 跳回来
    const params = new URLSearchParams(root.location.search);
    if (params.has('loginError')) {
      const message = params.get('loginError');
      params.delete('loginError');
      root.history.replaceState(null, '', root.location.pathname + (params.size ? `?${params}` : '') + root.location.hash);
      openAuth('login', `登录没有成功：${message}`);
    }
  }

  const passMode = () => Boolean(state.config?.pass);
  const passLoginUrl = () => `/auth/login?return=${encodeURIComponent(root.location.pathname + root.location.search + root.location.hash)}`;

  async function refresh() {
    const prevId = state.user?.id || null;
    try {
      const data = await api.get('/api/auth/me');
      state.user = data.user;
      state.needsAdmin = data.needsAdmin;
    } catch (error) {
      console.warn('读取登录状态失败', error);
    }
    render();
    if ((state.user?.id || null) !== prevId) {
      root.dispatchEvent(new CustomEvent('xunjing:auth-change', { detail: { user: state.user } }));
    }
    return state.user;
  }

  function bind() {
    document.addEventListener('click', event => {
      const target = event.target.closest('[data-account]');
      if (!target) return;
      const actions = {
        // 接了通行证：点登录直接去通行证
        login: () => (passMode() ? root.location.assign(passLoginUrl()) : openAuth('login')),
        register: () => openAuth('register'),
        open: openAccount,
        logout,
        'switch-auth': () => setMode(state.mode === 'login' ? 'register' : 'login'),
        close: () => target.closest('dialog')?.close()
      };
      actions[target.dataset.account]?.();
    });
    $('#authForm').addEventListener('submit', submitAuth);
    $('#passwordForm').addEventListener('submit', submitPassword);
    $('#daysInput')?.addEventListener('change', renderPricing);
    $('#nearbyDaysInput')?.addEventListener('change', renderPricing);
    root.addEventListener('xunjing:mode', renderPricing);
  }

  function render() {
    const user = state.user;
    const area = $('#accountArea');
    if (!user) {
      area.innerHTML = '<button class="primary-btn account-login" type="button" data-account="login">登录</button>';
    } else {
      area.innerHTML = `${user.role === 'admin' ? `<a class="ghost-btn top-nav-btn admin-link" href="/admin">${ADMIN_ICON}<span>后台</span></a>` : ''}
        <button class="points-chip" type="button" data-account="open" title="${escapeHTML(user.email)} · 查看积分与账号" aria-label="当前 ${user.points} 积分，点击查看账号">${POINTS_ICON}<span class="points-meta"><b>${user.points}</b><span class="points-unit">积分</span></span></button>`;
    }
    renderPricing();
  }

  // 首屏提示每项操作要多少积分；生成行程按当前模式选的天数算
  function renderPricing() {
    const note = $('#costNote');
    const pricing = state.config?.pricing;
    if (!note || !pricing) return;
    const mode = document.querySelector('[data-mode][aria-selected="true"]')?.dataset.mode || 'plan';
    const daysEl = mode === 'nearby' ? $('#nearbyDaysInput') : $('#daysInput');
    const days = Number(daysEl?.value) || 1;
    const parts = Object.entries(PRICE_LABELS).filter(([key]) => pricing[key] > 0)
      .map(([key, label]) => key === 'plan' ? `生成 ${days} 天行程 ${pricing.plan * days} 积分` : `${label} ${pricing[key]} 积分`);
    const welcome = !state.user && !passMode() && state.config.welcome > 0 ? `注册送 ${state.config.welcome} 积分` : '';
    note.textContent = [parts.join(' · '), welcome].filter(Boolean).join('，');
    note.classList.toggle('hidden', !note.textContent);
  }

  function ensure(reason) {
    if (state.user) return true;
    openAuth(state.needsAdmin ? 'register' : 'login', reason || '登录后才能使用 AI 规划。');
    return false;
  }

  function openAuth(mode, hint = '') {
    const pass = passMode();
    document.querySelectorAll('#authDialog .local-auth').forEach(node => node.classList.toggle('hidden', pass));
    $('#passLogin').classList.toggle('hidden', !pass);
    $('#passNote').classList.toggle('hidden', !pass);
    if (pass) $('#passLogin').href = passLoginUrl();
    setMode(mode);
    if (pass) {
      $('#authTitle').textContent = '登录寻境';
      $('#authNote').classList.add('hidden');
    }
    $('#authHint').textContent = hint;
    $('#authHint').classList.toggle('hidden', !hint);
    setMessage('#authMessage', '');
    const dialog = $('#authDialog');
    if (!dialog.open) dialog.showModal();
    (pass ? $('#passLogin') : $('#authEmail')).focus();
  }

  function setMode(mode) {
    state.mode = mode;
    const register = mode === 'register';
    $('#authTitle').textContent = register ? '注册寻境账号' : '登录寻境';
    $('#authSubmit').textContent = register ? '注册并登录' : '登录';
    $('#authSwitch').textContent = register ? '已有账号？去登录' : '没有账号？注册一个';
    $('#authPassword').autocomplete = register ? 'new-password' : 'current-password';
    const notes = [];
    if (register && state.needsAdmin) notes.push('还没有管理员：第一个注册的账号就是管理员。');
    if (register && state.config?.welcome > 0) notes.push(`注册即送 ${state.config.welcome} 积分。`);
    if (register && state.config && !state.config.allowRegister && !state.needsAdmin) notes.push('当前暂未开放注册。');
    $('#authNote').textContent = notes.join('');
    $('#authNote').classList.toggle('hidden', !notes.length);
  }

  async function submitAuth(event) {
    event.preventDefault();
    const button = $('#authSubmit');
    button.disabled = true;
    setMessage('#authMessage', '');
    try {
      const payload = { email: $('#authEmail').value.trim(), password: $('#authPassword').value };
      const { user } = await api.post(state.mode === 'register' ? '/api/auth/register' : '/api/auth/login', payload);
      state.user = user;
      state.needsAdmin = false;
      $('#authPassword').value = '';
      $('#authDialog').close();
      render();
      if (user.role === 'admin' && state.mode === 'register') root.location.href = '/admin';
    } catch (error) {
      setMessage('#authMessage', error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  async function logout() {
    try { await api.post('/api/auth/logout'); } catch (error) { console.warn('退出失败', error); }
    state.user = null;
    $('#accountDialog').close();
    render();
  }

  async function openAccount(notice = '') {
    // 重新读站点配置，后台刚改的店铺链接和价格马上生效
    try { state.config = await api.config(); } catch (error) { console.warn('读取站点配置失败', error); }
    const user = await refresh();
    if (!user) return openAuth('login');
    $('#accountNotice').textContent = typeof notice === 'string' ? notice : '';
    $('#accountNotice').classList.toggle('hidden', !$('#accountNotice').textContent);
    $('#accountEmail').textContent = user.email;
    $('#accountRole').textContent = user.role === 'admin' ? '管理员' : '用户';
    $('#accountPoints').textContent = user.points;
    $('#accountAdmin').classList.toggle('hidden', user.role !== 'admin');
    const pass = state.config?.pass;
    $('#passShopLink').href = pass ? `${pass.centerUrl}#shop` : '#';
    $('#passShopLink').classList.toggle('hidden', !pass);
    $('#passCenterLink').href = pass ? pass.centerUrl : '#';
    $('#passCenterLink').classList.toggle('hidden', !pass);
    $('#passwordBox').classList.toggle('hidden', Boolean(pass));
    const pricing = state.config?.pricing || {};
    $('#accountPricing').textContent = Object.entries(PRICE_LABELS)
      .map(([key, label]) => `${label} ${pricing[key] ? `${pricing[key]} 积分${key === 'plan' ? '/天' : ''}` : '免费'}`).join(' · ');
    setMessage('#passwordMessage', '');
    if (!$('#accountDialog').open) $('#accountDialog').showModal();
    loadLedger();
  }

  async function loadLedger() {
    const list = $('#ledgerList');
    list.innerHTML = '<li class="muted">加载中…</li>';
    try {
      const { items } = await api.get('/api/me/ledger');
      list.innerHTML = items.length ? items.map(item => `
        <li><span><b>${escapeHTML(TYPE_LABELS[item.type] || item.type)}</b>${escapeHTML(item.note)}<small>${formatTime(item.createdAt)}</small></span>
        <em class="${item.points > 0 ? 'plus' : 'minus'}">${item.points > 0 ? '+' : ''}${item.points}</em></li>`).join('')
        : '<li class="muted">还没有积分记录</li>';
    } catch (error) {
      list.innerHTML = `<li class="muted">${escapeHTML(error.message)}</li>`;
    }
  }

  async function submitPassword(event) {
    event.preventDefault();
    try {
      await api.post('/api/me/password', { oldPassword: $('#oldPassword').value, newPassword: $('#newPassword').value });
      event.target.reset();
      setMessage('#passwordMessage', '密码已修改，其他设备上的登录已退出。');
    } catch (error) {
      setMessage('#passwordMessage', error.message, true);
    }
  }

  function setMessage(selector, text, isError = false) {
    const node = $(selector);
    node.textContent = text;
    node.classList.toggle('error', isError);
  }

  function formatTime(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function escapeHTML(value) { return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])); }

  root.Account = { init, ensure, refresh, get user() { return state.user; } };
})(window);
