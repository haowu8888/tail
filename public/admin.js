(function () {
  'use strict';

  const $ = selector => document.querySelector(selector);
  const api = window.ApiClient;
  const TYPE_LABELS = { grant: '赠送', consume: '消耗', refund: '退回', adjust: '调整', redeem: '兑换' };
  const STATUS_LABELS = { active: '可用', used: '已使用', void: '已作废' };
  // 首页旧版把模型配置存在浏览器里；后台还没配置时拿来预填
  const LEGACY_MODEL_KEY = 'xunjing_model_settings';
  const LEGACY_SOURCE_KEY = 'xunjing_source_settings';
  const state = { me: null, tab: 'overview', users: { page: 1, q: '' }, ledger: { page: 1, userId: 0, email: '' }, settings: null, action: null };

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    bind();
    const { user } = await api.get('/api/auth/me').catch(() => ({ user: null }));
    if (user?.role === 'admin') return enter(user);
    showGate(user);
  }

  function showGate(user) {
    $('#adminShell').classList.add('hidden');
    $('#adminGate').classList.remove('hidden');
    if (user) $('#gateText').textContent = `当前登录的 ${user.email} 不是管理员，请换管理员账号登录。`;
  }

  function enter(user) {
    state.me = user;
    $('#adminWho').textContent = user.email;
    $('#adminGate').classList.add('hidden');
    $('#adminShell').classList.remove('hidden');
    selectTab(readHashTab() || 'overview');
  }

  function bind() {
    window.addEventListener('xunjing:auth-required', () => showGate(null));
    $('#gateForm').addEventListener('submit', async event => {
      event.preventDefault();
      try {
        const { user } = await api.post('/api/auth/login', { email: $('#gateEmail').value.trim(), password: $('#gatePassword').value });
        if (user.role !== 'admin') throw new Error('这个账号不是管理员');
        enter(user);
      } catch (error) {
        setMessage('#gateMessage', error.message, true);
      }
    });
    document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => selectTab(button.dataset.tab)));
    document.addEventListener('click', handleClick);
    $('#userSearch').addEventListener('submit', event => {
      event.preventDefault();
      state.users = { page: 1, q: $('#userQuery').value.trim() };
      loadUsers();
    });
    $('#redeemGenerate').addEventListener('submit', generateCodes);
    $('#modelForm').addEventListener('submit', event => saveSettings(event, 'model', readModelForm, '#modelMessage', '模型配置已保存'));
    $('#amapForm').addEventListener('submit', event => saveSettings(event, 'amap', () => ({ amapKey: $('#amapKey').value.trim() }), '#amapMessage', '高德 Key 已保存'));
    $('#pricingForm').addEventListener('submit', event => saveSettings(event, 'pricing', readPricingForm, '#pricingMessage', '积分规则已保存'));
    $('#siteForm').addEventListener('submit', event => saveSettings(event, 'site', () => ({ allowRegister: $('#allowRegister').checked }), '#siteMessage', '已保存'));
    $('#shopForm').addEventListener('submit', event => saveSettings(event, 'site', () => ({ buyUrl: $('#shopUrl').value.trim() }), '#shopMessage', '已保存，用户能看到去店铺购买的按钮'));
    $('#modelList').addEventListener('change', () => { if ($('#modelList').value) $('#modelName').value = $('#modelList').value; });
    $('#actionForm').addEventListener('submit', submitAction);
    window.addEventListener('hashchange', () => { const tab = readHashTab(); if (tab && tab !== state.tab && state.me) selectTab(tab); });
  }

  function readHashTab() {
    const tab = location.hash.slice(1);
    return document.querySelector(`[data-panel="${CSS.escape(tab)}"]`) ? tab : '';
  }

  function selectTab(tab) {
    state.tab = tab;
    if (location.hash.slice(1) !== tab) history.replaceState(null, '', `#${tab}`);
    document.querySelectorAll('[data-tab]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.tab === tab)));
    document.querySelectorAll('[data-panel]').forEach(panel => panel.classList.toggle('hidden', panel.dataset.panel !== tab));
    const loaders = { overview: loadOverview, users: loadUsers, ledger: loadLedger, redeem: loadCodes, settings: loadSettings };
    loaders[tab]().catch(error => toast(error.message, true));
  }

  function handleClick(event) {
    const target = event.target.closest('[data-admin]');
    if (!target) return;
    const id = Number(target.dataset.id);
    const actions = {
      theme: () => document.documentElement.classList.toggle('dark'),
      reload: loadOverview,
      'go-settings': () => selectTab('settings'),
      'user-points': () => openAction('points', id, target.dataset.email),
      'user-password': () => openAction('password', id, target.dataset.email),
      'user-toggle': () => toggleUser(id, target.dataset.disabled !== 'true'),
      'user-ledger': () => { state.ledger = { page: 1, userId: id, email: target.dataset.email }; selectTab('ledger'); },
      'clear-ledger-filter': () => { state.ledger = { page: 1, userId: 0, email: '' }; loadLedger(); },
      page: () => changePage(target.dataset.list, Number(target.dataset.page)),
      'void-code': () => voidCode(id),
      'copy-codes': copyCodes,
      'test-model': testModel,
      'fetch-models': fetchModels,
      'clear-amap': clearAmap,
      'close-dialog': () => $('#actionDialog').close()
    };
    Promise.resolve().then(() => actions[target.dataset.admin]?.()).catch(error => toast(error.message, true));
  }

  // 概览
  async function loadOverview() {
    const data = await api.get('/api/admin/summary');
    const stats = [
      ['用户总数', data.users], ['今日新注册', data.newUsersToday], ['今日生成行程', data.plansToday],
      ['今日消耗积分', data.consumedToday], ['用户积分余额合计', data.pointsOutstanding], ['可用兑换码', data.activeCodes]
    ];
    $('#statGrid').innerHTML = stats.map(([label, value]) => `<div class="stat-card"><span>${label}</span><b>${Number(value).toLocaleString('zh-CN')}</b></div>`).join('');
    const alerts = [];
    if (!data.modelReady) alerts.push(['还没有配置 AI 模型，用户现在没法生成行程。', true]);
    if (!data.amapReady) alerts.push(['还没有配置高德 Key：行程没有真实路线、天气和评分（可选）。', false]);
    $('#setupAlerts').innerHTML = alerts.map(([text, urgent]) => `<div class="setup-alert${urgent ? ' urgent' : ''}"><span>${text}</span><button class="chip-btn" type="button" data-admin="go-settings">去配置</button></div>`).join('');
  }

  // 用户
  async function loadUsers() {
    const { page, q } = state.users;
    $('#userQuery').value = q;
    const data = await api.get(`/api/admin/users?page=${page}&q=${encodeURIComponent(q)}`);
    $('#userRows').innerHTML = data.items.length ? data.items.map(user => {
      const self = user.id === state.me.id;
      const attrs = `data-id="${user.id}" data-email="${escapeHTML(user.email)}"`;
      return `<tr class="${user.disabled ? 'is-disabled' : ''}">
        <td data-label="邮箱" class="email">${escapeHTML(user.email)}${self ? ' <small>(我)</small>' : ''}</td>
        <td data-label="角色">${user.role === 'admin' ? '<span class="badge admin">管理员</span>' : '用户'}</td>
        <td data-label="积分" class="num"><b>${user.points}</b></td>
        <td data-label="注册">${formatTime(user.createdAt)}</td>
        <td data-label="最近登录">${formatTime(user.lastLoginAt) || '—'}</td>
        <td data-label="状态">${user.disabled ? '<span class="badge off">已停用</span>' : '<span class="badge on">正常</span>'}</td>
        <td data-label="操作" class="row-actions">
          <button class="chip-btn" type="button" data-admin="user-points" ${attrs}>调积分</button>
          <button class="chip-btn" type="button" data-admin="user-ledger" ${attrs}>流水</button>
          <button class="chip-btn" type="button" data-admin="user-password" ${attrs}>重置密码</button>
          ${user.role === 'admin' ? '' : `<button class="chip-btn ${user.disabled ? '' : 'danger'}" type="button" data-admin="user-toggle" data-disabled="${user.disabled}" ${attrs}>${user.disabled ? '启用' : '停用'}</button>`}
        </td></tr>`;
    }).join('') : `<tr><td colspan="7" class="empty">${q ? '没有找到这个邮箱' : '还没有用户'}</td></tr>`;
    renderPager('#userPager', 'users', data);
  }

  async function toggleUser(id, disabled) {
    await api.post(`/api/admin/users/${id}/disable`, { disabled });
    toast(disabled ? '已停用，该用户已被退出登录' : '已启用');
    await loadUsers();
  }

  // 调积分 / 重置密码共用一个弹窗
  function openAction(kind, id, email) {
    state.action = { kind, id };
    $('#actionTitle').textContent = kind === 'points' ? '调整积分' : '重置密码';
    $('#actionSub').textContent = email;
    $('#actionFields').innerHTML = kind === 'points'
      ? `<label class="field"><span>增减积分（负数为扣除）</span><input id="actionDelta" type="number" step="1" required placeholder="如 20 或 -5"></label>
         <label class="field"><span>说明（用户在积分记录里能看到）</span><input id="actionNote" maxlength="60" placeholder="管理员加积分"></label>`
      : `<label class="field"><span>新密码（至少 8 位）</span><input id="actionPassword" type="text" autocomplete="off" minlength="8" maxlength="128" required></label>
         <p class="muted">重置后该用户所有设备都会退出登录，请把新密码告诉他。</p>`;
    setMessage('#actionMessage', '');
    $('#actionDialog').showModal();
    $('#actionFields input').focus();
  }

  async function submitAction(event) {
    event.preventDefault();
    const { kind, id } = state.action;
    const button = $('#actionSubmit');
    button.disabled = true;
    try {
      if (kind === 'points') {
        const delta = Number($('#actionDelta').value);
        const { balance } = await api.post(`/api/admin/users/${id}/points`, { delta, note: $('#actionNote').value.trim() });
        toast(`已调整，当前余额 ${balance}`);
      } else {
        await api.post(`/api/admin/users/${id}/password`, { password: $('#actionPassword').value });
        toast('密码已重置');
      }
      $('#actionDialog').close();
      await loadUsers();
    } catch (error) {
      setMessage('#actionMessage', error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  // 积分流水
  async function loadLedger() {
    const { page, userId, email } = state.ledger;
    $('#ledgerFilter').classList.toggle('hidden', !userId);
    $('#ledgerFilterText').textContent = email ? `只看 ${email}` : '';
    const data = await api.get(`/api/admin/ledger?page=${page}${userId ? `&userId=${userId}` : ''}`);
    $('#ledgerRows').innerHTML = data.items.length ? data.items.map(item => `<tr>
      <td data-label="时间">${formatTime(item.createdAt)}</td>
      <td data-label="用户" class="email">${escapeHTML(item.email)}</td>
      <td data-label="类型"><span class="badge type-${item.type}">${TYPE_LABELS[item.type] || item.type}</span></td>
      <td data-label="变动" class="num ${item.points > 0 ? 'plus' : 'minus'}">${item.points > 0 ? '+' : ''}${item.points}</td>
      <td data-label="余额" class="num">${item.balanceAfter}</td>
      <td data-label="说明">${escapeHTML(item.note)}</td></tr>`).join('')
      : '<tr><td colspan="6" class="empty">还没有积分流水</td></tr>';
    renderPager('#ledgerPager', 'ledger', data);
  }

  function renderPager(selector, list, { total, page, pageSize }) {
    const pages = Math.max(1, Math.ceil(total / pageSize));
    $(selector).innerHTML = pages > 1 ? `
      <button class="chip-btn" type="button" data-admin="page" data-list="${list}" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>上一页</button>
      <span>第 ${page} / ${pages} 页 · 共 ${total} 条</span>
      <button class="chip-btn" type="button" data-admin="page" data-list="${list}" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>下一页</button>`
      : `<span>共 ${total} 条</span>`;
  }

  function changePage(list, page) {
    state[list].page = page;
    return list === 'users' ? loadUsers() : loadLedger();
  }

  // 兑换码
  async function loadCodes() {
    const [{ items }, settings] = await Promise.all([api.get('/api/admin/redeem'), api.get('/api/admin/settings')]);
    renderShop(settings.site.buyUrl);
    $('#codeRows').innerHTML = items.length ? items.map(item => `<tr class="${item.status === 'active' ? '' : 'is-disabled'}">
      <td data-label="尾号"><code>…${escapeHTML(item.tail)}</code></td>
      <td data-label="积分" class="num">${item.points}</td>
      <td data-label="备注">${escapeHTML(item.note) || '—'}</td>
      <td data-label="状态"><span class="badge code-${item.status}">${STATUS_LABELS[item.status]}</span></td>
      <td data-label="使用者" class="email">${item.usedBy ? `${escapeHTML(item.usedBy)}<small>${formatTime(item.usedAt)}</small>` : '—'}</td>
      <td data-label="生成时间">${formatTime(item.createdAt)}</td>
      <td data-label="操作" class="row-actions">${item.status === 'active' ? `<button class="chip-btn danger" type="button" data-admin="void-code" data-id="${item.id}">作废</button>` : ''}</td></tr>`).join('')
      : '<tr><td colspan="7" class="empty">还没有生成过兑换码</td></tr>';
  }

  function renderShop(url) {
    $('#shopUrl').value = url || '';
    $('#shopState').textContent = url ? '已设置' : '未设置';
    $('#shopState').className = `badge ${url ? 'on' : 'off'}`;
  }

  async function generateCodes(event) {
    event.preventDefault();
    const payload = { points: Number($('#codePoints').value), count: Number($('#codeCount').value), note: $('#codeNote').value.trim() };
    const { codes } = await api.post('/api/admin/redeem', payload).catch(error => { toast(error.message, true); return {}; });
    if (!codes) return;
    $('#codeText').value = codes.join('\n');
    $('#codeOutput').classList.remove('hidden');
    toast(`已生成 ${codes.length} 张`);
    await loadCodes();
  }

  async function copyCodes() {
    await navigator.clipboard.writeText($('#codeText').value);
    toast('已复制');
  }

  async function voidCode(id) {
    await api.post(`/api/admin/redeem/${id}/void`, {});
    toast('已作废');
    await loadCodes();
  }

  // 配置
  async function loadSettings() {
    const settings = await api.get('/api/admin/settings');
    state.settings = settings;
    $('#amapKey').value = '';
    $('#amapKey').placeholder = settings.amap ? `已保存 …${settings.amap.keyTail}，填写新 Key 可替换` : '未配置';
    fillModel(settings.model);
    for (const [key, value] of Object.entries(settings.pricing)) {
      const input = $(`#pricingForm [name="${key}"]`);
      if (input) input.value = value;
    }
    $('#allowRegister').checked = settings.site.allowRegister;
  }

  function fillModel(model) {
    $('#modelApiKey').value = '';
    if (model) {
      $('#modelApiUrl').value = model.apiUrl;
      $('#modelName').value = model.model;
      $('#modelApiKey').placeholder = `已保存 …${model.keyTail}，留空不修改`;
      return;
    }
    $('#modelApiKey').placeholder = '填写 API Key';
    const legacy = readLegacy();
    if (legacy.model?.apiUrl) {
      $('#modelApiUrl').value = legacy.model.apiUrl;
      $('#modelName').value = legacy.model.model || '';
      $('#modelApiKey').value = legacy.model.apiKey || '';
      if (legacy.amapKey && !state.settings?.amap) $('#amapKey').value = legacy.amapKey;
      setMessage('#modelMessage', '已用这个浏览器之前在首页保存的配置预填，确认无误后点“保存”。');
    }
  }

  function readLegacy() {
    try {
      return { model: JSON.parse(localStorage.getItem(LEGACY_MODEL_KEY) || 'null'), amapKey: JSON.parse(localStorage.getItem(LEGACY_SOURCE_KEY) || 'null')?.amapKey };
    } catch {
      return {};
    }
  }

  function readModelForm() {
    return { apiUrl: $('#modelApiUrl').value.trim(), model: $('#modelName').value.trim(), apiKey: $('#modelApiKey').value.trim() };
  }

  function readPricingForm() {
    return Object.fromEntries([...$('#pricingForm').querySelectorAll('input[name]')].map(input => [input.name, Number(input.value)]));
  }

  async function saveSettings(event, section, read, messageSelector, done) {
    event.preventDefault();
    const button = event.submitter || event.target.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const settings = await api.put(`/api/admin/settings/${section}`, read());
      state.settings = settings;
      if (section === 'model') fillModel(settings.model);
      if (section === 'amap') {
        $('#amapKey').value = '';
        $('#amapKey').placeholder = settings.amap ? `已保存 …${settings.amap.keyTail}，填写新 Key 可替换` : '未配置';
      }
      if (section === 'site') renderShop(settings.site.buyUrl);
      setMessage(messageSelector, section === 'site' && messageSelector === '#shopMessage' && !settings.site.buyUrl ? '已清空店铺链接，用户不会看到购买入口' : done);
    } catch (error) {
      setMessage(messageSelector, error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  async function clearAmap() {
    const settings = await api.put('/api/admin/settings/amap', { clear: true });
    state.settings = settings;
    $('#amapKey').value = '';
    $('#amapKey').placeholder = '未配置';
    setMessage('#amapMessage', '高德 Key 已清除');
  }

  async function testModel() {
    const button = document.querySelector('[data-admin="test-model"]');
    button.disabled = true;
    setMessage('#modelMessage', '正在测试连接…');
    try {
      await api.post('/api/admin/settings/test', readModelForm());
      setMessage('#modelMessage', '连接成功，当前接口、模型和 Key 可用。');
    } catch (error) {
      setMessage('#modelMessage', `连接失败：${error.message}`, true);
    } finally {
      button.disabled = false;
    }
  }

  async function fetchModels() {
    const button = document.querySelector('[data-admin="fetch-models"]');
    button.disabled = true;
    button.textContent = '获取中…';
    try {
      const { models } = await api.post('/api/admin/settings/models', readModelForm());
      const select = $('#modelList');
      select.replaceChildren(new Option('选择模型', ''), ...models.map(id => new Option(id, id)));
      select.value = models.includes($('#modelName').value.trim()) ? $('#modelName').value.trim() : '';
      $('#modelListField').classList.remove('hidden');
      setMessage('#modelMessage', `共 ${models.length} 个模型，选一个后点保存。`);
    } catch (error) {
      $('#modelListField').classList.add('hidden');
      setMessage('#modelMessage', `获取模型失败：${error.message}`, true);
    } finally {
      button.disabled = false;
      button.textContent = '获取模型';
    }
  }

  function setMessage(selector, text, isError = false) {
    const node = $(selector);
    node.textContent = text;
    node.classList.toggle('error', isError);
  }

  let toastTimer;
  function toast(text, isError = false) {
    const node = $('#toast');
    node.textContent = text;
    node.classList.toggle('error', isError);
    node.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.add('hidden'), 2600);
  }

  function formatTime(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { year: '2-digit', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function escapeHTML(value) { return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])); }
})();
