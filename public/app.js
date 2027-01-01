(function () {
  'use strict';

  const $ = selector => document.querySelector(selector);
  const state = {
    trip: null,
    edit: null,
    metaIndex: null,
    foodIndex: null,
    foodItems: [],
    day: '第1天',
    busy: false,
    weather: null,
    draftShown: false,
    isSharedView: false,
    planAbort: null
  };
  // 本次打开页面已经请求过的路段，失败的不反复请求
  const requestedLegs = new Set();
  const WEATHER_TTL_MS = 30 * 60_000;
  const THEME_KEY = 'xunjing_theme';
  const LEG_MODES = { walk: ['🚶', '步行'], transit: ['🚇', '公交'], taxi: ['🚕', '打车'], drive: ['🚗', '自驾'] };
  const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
  const model = TripModel.create(PlannerCore);
  const tools = TripTools.create({ storage: TripStorage, exporters: TravelExport, api: ApiClient, getTrip: () => state.trip, onLoad: acceptTrip, setStatus });

  document.addEventListener('DOMContentLoaded', init);

  function init() {
    syncThemeUI();
    bindEvents();
    Account.init({ api: ApiClient });
    IdeaView.init({ api: ApiClient, onPick: planIdea, onModeChange: setMode });
    NearbyView.init({ api: ApiClient, onPlan: planNearby });
    MapView.init('map', { onFocus: setActiveCard });
    registerServiceWorker();
    prefillFromQuery();
    tools.loadSharedTrip();
    tools.renderHistory();
    syncTripActions();
  }

  function prefillFromQuery() {
    const params = new URLSearchParams(location.search);
    const dest = (params.get('dest') || '').trim();
    const days = Number(params.get('days'));
    const theme = (params.get('theme') || '').trim();
    if (dest && $('#destInput')) $('#destInput').value = dest;
    if (Number.isInteger(days) && days >= 1 && days <= 7 && $('#daysInput')) {
      $('#daysInput').value = String(days);
      $('#daysInput').dispatchEvent(new Event('change'));
    }
    if (theme && $('#themeInput') && [...$('#themeInput').options].some(opt => opt.value === theme)) {
      $('#themeInput').value = theme;
    }
    if (dest) pulsePlanner();
  }

  function bindEvents() {
    $('#plannerForm').addEventListener('submit', event => {
      event.preventDefault();
      generatePlan();
    });
    $('#refineBar')?.addEventListener('submit', event => {
      event.preventDefault();
      refineCurrentTrip();
    });
    $('#foodSearchForm')?.addEventListener('submit', event => {
      event.preventDefault();
      if (state.foodIndex !== null) loadNearbyFood(state.foodIndex, $('#foodKeyword').value.trim());
    });
    $('#checklistAddForm')?.addEventListener('submit', event => {
      event.preventDefault();
      addChecklistItem();
    });
    document.querySelectorAll('[data-mode]').forEach(button => {
      button.addEventListener('click', () => setMode(button.dataset.mode));
    });
    document.addEventListener('click', handleDocumentClick);
    $('#editDialog').addEventListener('close', handleDialogClose);
    $('#metaDialog')?.addEventListener('close', handleMetaClose);
    document.querySelectorAll('dialog').forEach(dialog => {
      dialog.addEventListener('click', event => {
        if (event.target === dialog || event.target.closest('[data-close]')) dialog.close();
      });
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') tools.closeHistory();
    });
    $('#tripDate').addEventListener('change', event => {
      if (!state.trip) return;
      const { startDate, ...rest } = state.trip;
      acceptTrip(event.target.value ? { ...rest, startDate: event.target.value } : rest, { quiet: true });
    });
    window.addEventListener('xunjing:auth-change', () => {
      tools.syncHistory();
    });
  }

  function setMode(mode) {
    const isPlan = mode === 'plan';
    const isNearby = mode === 'nearby';
    const isIdeas = mode === 'ideas';
    document.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.mode === mode)));
    $('#plannerForm').classList.toggle('hidden', !isPlan);
    $('.example-strip').classList.toggle('hidden', !isPlan);
    NearbyView.setVisible(isNearby);
    IdeaView.setVisible(isIdeas);
    if (isPlan) $('#destInput').focus();
    window.dispatchEvent(new CustomEvent('xunjing:mode', { detail: { mode } }));
  }

  function planNearby(nearby) {
    const base = readPlannerInput();
    generatePlan({ ...base, dest: nearby.dest, days: nearby.days, origin: nearby.origin }, { button: $('#nearbyForm .primary-btn') });
  }

  function cancelPlan() {
    if (!state.planAbort) return;
    state.planAbort.abort();
    state.planAbort = null;
  }

  async function generatePlan(overrideInput = null, options = {}) {
    const input = overrideInput || readPlannerInput();
    if (!input.dest && !input.origin) {
      setStatus('缺少目的地', '先告诉我你想去哪，别让 AI 原地转圈。', true);
      return;
    }
    if (!Account.ensure('登录后才能生成行程，第一次用请先注册。')) return;
    setBusy(true);
    const controller = new AbortController();
    state.planAbort = controller;
    const stopLoading = Loading.start(options.button || $('#plannerForm .primary-btn'), '生成中…');
    $('#planProgress').classList.remove('hidden');
    state.draftShown = false;
    state.isSharedView = false;
    $('#steps').classList.remove('hidden');
    markSteps([]);
    const startMessage = input.origin
      ? `准备以「${input.origin.name}」为起点规划周边 ${input.origin.radiusKm || 15} 公里 ${input.days} 天微旅行，模型一般要 20～60 秒。`
      : `准备生成 ${input.dest} ${input.days} 天完整行程，模型一般要 20～60 秒。`;
    setStatus('正在规划', startMessage);
    try {
      markSteps(['plan']);
      await ApiClient.streamPlan(input, { progress: handleProgress, result: event => acceptTrip(event.trip) }, { signal: controller.signal });
      if (!state.draftShown) $('#workspace').scrollIntoView({ behavior: 'smooth' });
    } catch (err) {
      if (err.code === 'ABORTED' || err.name === 'AbortError') {
        setStatus('已取消生成', '你可以修改条件后重新规划。');
      } else {
        const missing = err.details?.missingSlots?.map(slot => `${slot.day}${slot.period}`).join('、');
        const detail = missing ? `${err.message} 缺失：${missing}` : translateError(err);
        setStatus('生成失败', detail, true);
      }
    } finally {
      state.planAbort = null;
      stopLoading();
      $('#planProgress').classList.add('hidden');
      setBusy(false);
    }
  }

  // AI 对话式局部微调：只改受影响的天或站
  async function refineCurrentTrip(presetInstruction = '') {
    const trip = state.trip;
    const inputEl = $('#refineInput');
    const instruction = (presetInstruction || inputEl?.value || '').trim();
    if (!trip) return;
    if (!instruction) {
      inputEl?.focus();
      return;
    }
    if (!Account.ensure('登录后才能使用 AI 微调行程。')) return;
    setBusy(true);
    const stopLoading = Loading.start($('#refineBtn'), '微调中…');
    setStatus('AI 正在微调行程', `按要求调整：「${instruction}」`);
    try {
      const { trip: nextTrip, changedCount } = await ApiClient.refine(trip, instruction);
      if (state.trip?.id !== trip.id) return;
      if (inputEl) inputEl.value = '';
      acceptTrip(nextTrip);
      setStatus('微调完成', changedCount ? `已按要求更新 ${changedCount} 站，未改动景点信息已保留。` : '行程顺序与细节已按要求微调。');
    } catch (err) {
      setStatus('微调失败', translateError(err), true);
    } finally {
      stopLoading();
      setBusy(false);
    }
  }

  // 推荐卡片“就去这”：带上推荐的天数和主题，直接生成行程
  function planIdea(idea) {
    $('#destInput').value = idea.name;
    if (idea.days) $('#daysInput').value = String(idea.days);
    $('#daysInput').dispatchEvent(new Event('change'));
    if (idea.theme) $('#themeInput').value = idea.theme;
    $('#workspace').scrollIntoView({ behavior: 'smooth' });
    generatePlan();
  }

  function handleProgress(event) {
    // 行程先出来：参考、费用、路线和住宿在后台补，补完再用完整结果替换
    if (event.step === 'draft' && event.trip) {
      acceptTrip(event.trip, { draft: true });
      setStatus('行程已出，正在补充', event.message || '整理游玩参考和费用');
      if (!state.draftShown) $('#workspace').scrollIntoView({ behavior: 'smooth' });
      state.draftShown = true;
      return;
    }
    const steps = ['plan', 'validate', 'repair', 'map'];
    markSteps(steps.slice(0, Math.max(1, steps.indexOf(event.step) + 1)));
    setStatus('正在生成', event.message || '处理中');
  }

  // draft：生成中的初稿，不存档；quiet：补路线、天气、改日期这类小更新，不改状态提示；shared：查看他人分享的行程
  function acceptTrip(trip, options = {}) {
    const updated = model.update(trip);
    if (state.trip?.id !== updated.id) state.day = '第1天';
    if (options.shared !== undefined) state.isSharedView = Boolean(options.shared);
    if (!options.draft && !options.shared) {
      TripStorage.saveTrip(updated);
      tools.saveRemote(updated);
    }
    state.trip = updated;
    markSteps(['plan', 'validate', 'repair', 'map']);
    renderTrip(updated);
    if (state.busy) setBusy(true);
    if (!options.quiet && !options.draft) setStatus('行程已载入', `${updated.days} 天共 ${updated.spots.length} 个停靠点。`);
    if (!options.draft) {
      refreshLegs(updated);
      refreshWeather(updated);
    }
  }

  function saveSharedToMine() {
    if (!state.trip) return;
    const cloned = { ...state.trip, id: String(Date.now()) };
    state.isSharedView = false;
    acceptTrip(cloned, { shared: false, quiet: true });
    setStatus('已保存到我的行程', Account.user ? '已存入本地并同步到云端档案。' : '已存入浏览器历史档案，登录后可跨设备同步。');
  }

  // 增删、替换景点后缺的路段用高德补算
  async function refreshLegs(trip) {
    if (!ApiClient.hasAmapKey()) return;
    const pairs = PlannerCore.travelPairs(trip.spots, trip.origin).filter(pair => !trip.legs?.[pair.key] && !requestedLegs.has(pair.key));
    if (!pairs.length) return;
    pairs.forEach(pair => requestedLegs.add(pair.key));
    try {
      const { legs } = await ApiClient.legs({ pairs, transport: trip.preferences?.transport, city: trip.dest });
      if (state.trip?.id !== trip.id || !Object.keys(legs).length) return;
      acceptTrip({ ...state.trip, legs: { ...state.trip.legs, ...legs } }, { quiet: true, shared: state.isSharedView });
    } catch (err) {
      console.warn('路线查询失败', err);
    }
  }

  // 天气预报只覆盖今天起 4 天，每次载入时重新查，30 分钟内不重复
  async function refreshWeather(trip) {
    const key = trip.startDate && ApiClient.hasAmapKey() ? trip.adcode || trip.dest : '';
    if (!key || (state.weather?.key === key && Date.now() - state.weather.at < WEATHER_TTL_MS)) return;
    try {
      const data = await ApiClient.weather({ dest: trip.dest, adcode: trip.adcode });
      state.weather = { key, data, at: Date.now() };
      if (state.trip?.id === trip.id) renderTrip(state.trip);
    } catch (err) {
      console.warn('天气查询失败', err);
    }
  }

  function readPlannerInput() {
    const hotel = ($('#hotelInput')?.value || '').trim();
    const notes = ($('#notesInput')?.value || '').trim();
    return {
      dest: $('#destInput').value.trim(),
      days: Number($('#daysInput').value),
      startDate: $('#dateInput').value || undefined,
      preferences: {
        pace: $('#paceInput').value,
        budget: $('#budgetInput').value,
        theme: $('#themeInput').value,
        transport: $('#transportInput').value,
        ...(hotel ? { hotel } : {}),
        ...(notes ? { notes } : {})
      }
    };
  }

  function renderTrip(trip) {
    const days = listDays(trip);
    if (state.day !== 'all' && !days.some(day => day.name === state.day)) state.day = days[0]?.name || 'all';
    $('#resultTitle').textContent = trip.title;
    renderBudget(trip);
    $('#spotCount').textContent = trip.spots.length;
    $('#routeKm').textContent = describeRoute(days);
    $('#routeKm').classList.remove('hidden');
    $('#tripDate').value = trip.startDate || '';
    $('#tripDateLabel').classList.remove('hidden');
    $('#steps').classList.add('hidden');
    $('#refineBar')?.classList.remove('hidden');
    $('#saveSharedBtn')?.classList.toggle('hidden', !state.isSharedView);
    renderDayTabs(days);
    $('#timeline').replaceChildren(...days.flatMap(renderDayGroup));
    SourceView.render(trip);
    selectDay(state.day);
    renderQuality(trip);
    tools.renderHistory();
    syncTripActions();
  }

  // 费用按当前景点实时估算：增删、替换或记录实际花费后实时更新
  function renderBudget(trip) {
    const budget = PlannerCore.estimateBudget(trip);
    $('#resultPrice').textContent = budget ? `人均约 ¥${budget.total.toLocaleString('zh-CN')}` : (trip.budget || '费用待核实');
    const parts = budget ? ShareImage.budgetParts(budget) : [];
    if (budget?.unpriced.length) parts.push(`${budget.unpriced.length} 站未估价`);
    const checkedCount = trip.spots.filter(spot => spot.checked).length;
    const actualList = trip.spots.filter(spot => Number.isFinite(spot.actualCost));
    const companion = [];
    if (checkedCount) companion.push(`已打卡 ${checkedCount}/${trip.spots.length} 站`);
    if (actualList.length) {
      const actualSum = actualList.reduce((sum, spot) => sum + spot.actualCost, 0);
      companion.push(`实际已记 ¥${actualSum.toLocaleString('zh-CN')}`);
    }
    const summaryText = [
      parts.length ? `${parts.join(' · ')}（AI 估算，仅供参考）` : '',
      companion.length ? companion.join(' · ') : ''
    ].filter(Boolean).join(' ｜ ');
    $('#budgetBreakdown').textContent = summaryText;
    $('#budgetBreakdown').classList.toggle('hidden', !summaryText);
  }

  // 按天分组：每天单独计算里程，不把前一天的终点和后一天的起点连起来；有高德路线时用真实耗时
  function listDays(trip) {
    const names = Array.from({ length: trip.days }, (_, index) => `第${index + 1}天`);
    trip.spots.forEach(spot => { if (!names.includes(spot.day)) names.push(spot.day); });
    const origin = PlannerCore.normalizeOrigin(trip.origin);
    const pairs = PlannerCore.travelPairs(trip.spots, origin);
    return names.map(name => {
      const entries = trip.spots.map((spot, index) => ({ spot, index })).filter(entry => entry.spot.day === name);
      const located = entries.map(entry => entry.spot).filter(PlannerCore.isValidCoordinate);
      const routePoints = name === '第1天' && origin && PlannerCore.isValidCoordinate(origin) && located.length
        ? [{ ...located[0], name: PlannerCore.ORIGIN_NAME, lat: origin.lat, lng: origin.lng }, ...located]
        : located;
      const km = routePoints.length > 1 ? PlannerCore.buildRouteSummary(routePoints).totalKm : 0;
      const dayPairs = pairs.filter(pair => pair.day === name);
      const legs = dayPairs.map(pair => trip.legs?.[pair.key]).filter(Boolean);
      const minutes = legs.length === dayPairs.length && legs.length ? legs.reduce((sum, leg) => sum + (leg.minutes || 0), 0) : null;
      return { name, entries, km, minutes };
    });
  }

  function describeRoute(days) {
    if (days.every(day => day.minutes !== null || day.entries.length < 2)) {
      const minutes = days.reduce((sum, day) => sum + (day.minutes || 0), 0);
      if (minutes) return `路上共约 ${formatMinutes(minutes)}`;
    }
    return `直线约 ${roundKm(days.reduce((sum, day) => sum + day.km, 0))} km`;
  }

  function describeDay(day) {
    return day.minutes !== null ? `路上约 ${formatMinutes(day.minutes)}` : `直线约 ${day.km} km`;
  }

  const formatMinutes = PlannerCore.formatMinutes;

  function roundKm(value) {
    return Math.round(value * 10) / 10;
  }

  function renderDayTabs(days) {
    const tabs = [{ name: 'all', label: '全部', meta: `${days.length} 天` }, ...days.map(day => ({ name: day.name, label: day.name, meta: `${day.entries.length} 站` }))];
    $('#dayTabs').replaceChildren(...tabs.map(tab => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.dataset.action = 'day';
      button.dataset.day = tab.name;
      button.style.setProperty('--day-color', tab.name === 'all' ? 'var(--ink)' : MapView.dayColor(tab.name));
      button.innerHTML = `<i aria-hidden="true"></i>${escapeHTML(tab.label)}<small>${escapeHTML(tab.meta)}</small>`;
      return button;
    }));
    $('#dayTabs').classList.toggle('hidden', !days.length);
  }

  function renderDayGroup(day) {
    const heading = document.createElement('div');
    heading.className = 'day-heading';
    heading.dataset.day = day.name;
    heading.style.setProperty('--day-color', MapView.dayColor(day.name));
    const forecast = dayForecast(state.trip, day.name);
    heading.innerHTML = `<strong>${escapeHTML(day.name)}${forecast.date ? `<small>${escapeHTML(forecast.date)}</small>` : ''}</strong><span>${day.entries.length} 站 · ${escapeHTML(describeDay(day))}</span>`;
    const nodes = [heading];
    if (forecast.weather) nodes.push(renderWeather(day.name, forecast));
    const origin = day.name === '第1天' ? PlannerCore.normalizeOrigin(state.trip.origin) : null;
    if (origin && day.entries.length) {
      nodes.push(renderOriginCard(origin));
      if (PlannerCore.isValidCoordinate(origin)) {
        nodes.push(renderLeg({ name: PlannerCore.ORIGIN_NAME, lat: origin.lat, lng: origin.lng }, day.entries[0].spot));
      }
    }
    day.entries.forEach(({ spot, index }, order) => {
      if (order) nodes.push(renderLeg(day.entries[order - 1].spot, spot));
      nodes.push(renderSpotCard(spot, index, order + 1, order, day.entries.length));
    });
    const stay = PlannerCore.normalizeStays(state.trip.stays).find(item => item.day === day.name);
    if (stay && day.entries.length) nodes.push(renderStay(stay));
    return nodes;
  }

  function renderOriginCard(origin) {
    const card = document.createElement('article');
    card.className = 'origin-card';
    card.dataset.day = '第1天';
    card.style.setProperty('--day-color', MapView.dayColor('第1天'));
    const hasCoords = PlannerCore.isValidCoordinate(origin);
    const meta = [origin.radiusKm ? `周边 ${origin.radiusKm} km` : '', origin.address && origin.address !== origin.name ? origin.address : ''].filter(Boolean).join(' · ');
    card.innerHTML = `
      <div class="spot-rail"><span class="origin-num" aria-hidden="true">起</span></div>
      <div class="origin-body">
        <div class="origin-head">
          <div>
            <span class="origin-label">从当前位置出发</span>
            <strong>${escapeHTML(origin.name)}</strong>
            ${meta ? `<small>${escapeHTML(meta)}</small>` : ''}
          </div>
          ${hasCoords ? '<button class="chip-btn" type="button" data-action="focus-origin">定位起点</button>' : ''}
        </div>
      </div>`;
    return card;
  }

  // 出发日期 + 第几天 → “12月1日 周一”，再对上高德天气预报
  function dayForecast(trip, dayName) {
    if (!trip?.startDate) return {};
    const offset = Number(dayName.match(/\d+/)?.[0] || 1) - 1;
    const date = new Date(`${trip.startDate}T00:00:00`);
    date.setDate(date.getDate() + offset);
    const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const cast = state.weather?.data?.casts?.find(item => item.date === iso);
    const weather = cast ? (cast.day === cast.night || !cast.night ? cast.day : `${cast.day}转${cast.night}`) : '';
    return {
      date: `${date.getMonth() + 1}月${date.getDate()}日 周${WEEKDAYS[date.getDay()]}`,
      weather,
      temp: cast ? `${cast.low}~${cast.high}℃` : '',
      wet: /雨|雪/.test(weather)
    };
  }

  function renderWeather(dayName, forecast) {
    const row = document.createElement('p');
    row.className = `weather-row${forecast.wet ? ' wet' : ''}`;
    row.dataset.day = dayName;
    const icon = forecast.wet ? (forecast.weather.includes('雪') ? '❄️' : '🌧️') : /晴/.test(forecast.weather) ? '☀️' : '⛅';
    row.textContent = `${icon} ${forecast.weather} ${forecast.temp}${forecast.wet ? ' · 记得带伞，户外景点可以换成室内' : ''}`;
    return row;
  }

  function renderLeg(from, to) {
    const row = document.createElement('div');
    row.className = 'leg-row';
    row.dataset.day = to.day;
    row.style.setProperty('--day-color', MapView.dayColor(to.day));
    const hasCoords = PlannerCore.isValidCoordinate(from) && PlannerCore.isValidCoordinate(to);
    const leg = hasCoords ? state.trip.legs?.[PlannerCore.legKey(from, to)] : null;
    const navHref = hasCoords ? PlannerCore.buildAmapNavUrl(to, from, leg?.mode || 'car') : '';
    const navHtml = navHref ? `<a class="leg-nav" href="${escapeHTML(navHref)}" target="_blank" rel="noopener" title="用高德地图导航这一段">导航</a>` : '';
    if (!leg) {
      const km = hasCoords ? roundKm(PlannerCore.distanceKm(from, to)) : null;
      row.innerHTML = `<span class="leg-pill muted">${km === null ? '路线未知' : `直线约 ${km} km`}</span>${navHtml}`;
      return row;
    }
    const [icon, label] = LEG_MODES[leg.mode] || ['➡️', '前往'];
    const parts = [`${label}约 ${formatMinutes(leg.minutes || 1)}`, leg.km ? `${leg.km} km` : '', leg.cost ? `¥${leg.cost}` : ''].filter(Boolean);
    const notes = [leg.summary, leg.taxi ? `打车约 ${formatMinutes(leg.taxi.minutes || 1)}${leg.taxi.cost ? ` ¥${leg.taxi.cost}` : ''}` : ''].filter(Boolean).join(' · ');
    row.innerHTML = `<span class="leg-pill"><b>${icon}</b>${escapeHTML(parts.join(' · '))}${notes ? `<small>${escapeHTML(notes)}</small>` : ''}</span>${navHtml}`;
    return row;
  }

  function renderStay(stay) {
    const row = document.createElement('div');
    row.className = 'stay-row';
    row.dataset.day = stay.day;
    const search = `https://uri.amap.com/search?keyword=${encodeURIComponent(`${state.trip.dest} ${stay.area} 酒店`)}&src=xunjing&callnative=0`;
    const meta = [stay.reason, stay.price !== null ? `约 ¥${stay.price}/人·晚` : ''].filter(Boolean).join(' · ');
    row.innerHTML = `<span aria-hidden="true">🏨</span><div><b>今晚住：${escapeHTML(stay.area)}</b>${meta ? `<small>${escapeHTML(meta)}</small>` : ''}</div><a href="${search}" target="_blank" rel="noopener">找酒店</a>`;
    return row;
  }

  function selectDay(day) {
    state.day = day;
    document.querySelectorAll('#dayTabs button').forEach(button => button.setAttribute('aria-selected', String(button.dataset.day === day)));
    document.querySelectorAll('#timeline [data-day]').forEach(node => { node.hidden = day !== 'all' && node.dataset.day !== day; });
    if (!state.trip) return;
    MapView.draw(state.trip.spots, day, state.trip.legs, state.trip.origin);
    const days = listDays(state.trip);
    const selected = days.find(item => item.name === day);
    $('#mapHint').textContent = selected
      ? `${selected.name} · ${selected.entries.length} 站 · ${selected.minutes !== null ? describeDay(selected) : `直线约 ${selected.km} km（非导航里程）`}`
      : `全部 ${days.length} 天 · 各天分开显示 · ${describeRoute(days)}`;
  }

  function renderQuality(trip) {
    const { quality, completeness } = trip;
    const notices = [];
    const jumps = (quality.longJumps || []).map(jump => `${jump.from} 到 ${jump.to} 约 ${jump.km}km`).join('；');
    if (jumps) notices.push(`长距离移动提醒：${jumps}`);
    const out = (quality.outOfRadius || []).map(item => `${item.name}（距起点 ${item.km}km）`).join('、');
    if (out) notices.push(`超出周边范围提醒：${out}，可点「换成」或用 AI 微调替换为更近的景点`);
    if (quality.duplicateNames?.length) notices.push(`重复景点：${quality.duplicateNames.join('、')}`);
    if (!completeness.isComplete) notices.push(`缺少时段：${completeness.missingSlots.map(slot => `${slot.day}${slot.period}`).join('、')}`);
    $('#qualityNotice').textContent = notices.join('。');
    $('#qualityNotice').classList.toggle('hidden', !notices.length);
  }

  function renderSpotCard(spot, index, order, dayPos, dayTotal) {
    const card = document.createElement('article');
    card.className = `spot-card${spot.checked ? ' is-checked' : ''}`;
    card.dataset.index = index;
    card.dataset.day = spot.day;
    card.style.setProperty('--day-color', MapView.dayColor(spot.day));
    const navHref = PlannerCore.isValidCoordinate(spot) ? PlannerCore.buildAmapNavUrl(spot) : '';
    const noteBar = renderSpotNote(spot);
    const canMoveUp = dayPos > 0;
    const canMoveDown = dayPos < dayTotal - 1;
    card.innerHTML = `
      <div class="spot-rail"><button class="spot-check-btn" type="button" data-action="toggle-check" data-index="${index}" aria-pressed="${Boolean(spot.checked)}" title="${spot.checked ? '取消打卡' : '点击标记已打卡'}">${spot.checked ? '✓' : order}</button></div>
      <div class="spot-body">
        <div class="spot-meta"><span class="period">${escapeHTML(spot.period)}</span><span>${escapeHTML(spot.time || '')}</span><span>${escapeHTML(spot.icon || '')}</span>${renderCost(spot)}</div>
        <h3>${escapeHTML(spot.name)}</h3>
        <p class="spot-desc">${escapeHTML(spot.desc || '暂无描述')}</p>
        ${noteBar}
        ${renderAlts(spot.alts || [], index)}
        <div class="spot-actions">
          <button type="button" data-action="poi" data-index="${index}">详情</button>
          <button type="button" data-action="focus" data-index="${index}">定位</button>
          ${navHref ? `<a class="nav-link" href="${escapeHTML(navHref)}" target="_blank" rel="noopener">导航</a>` : ''}
          ${ApiClient.hasAmapKey() && PlannerCore.isValidCoordinate(spot) ? `<button type="button" data-action="food" data-index="${index}" title="搜周边 1.2km 内高分餐厅">🍜 找吃的</button>` : ''}
          <button type="button" data-action="meta" data-index="${index}">记账/改时</button>
          ${canMoveUp ? `<button type="button" data-action="move-up" data-index="${index}" title="上移一站">↑</button>` : ''}
          ${canMoveDown ? `<button type="button" data-action="move-down" data-index="${index}" title="下移一站">↓</button>` : ''}
          <button type="button" data-action="edit" data-index="${index}">手动改</button>
          <button type="button" data-action="add" data-index="${index}">加一站</button>
          <button type="button" data-action="delete" data-index="${index}">删除</button>
        </div>
      </div>`;
    return card;
  }

  function renderSpotNote(spot) {
    const parts = [];
    if (Number.isFinite(spot.actualCost)) parts.push(`<b>实花 ¥${spot.actualCost}</b>`);
    if (spot.note) parts.push(`<span>📝 ${escapeHTML(spot.note)}</span>`);
    return parts.length ? `<div class="spot-note-bar">${parts.join('')}</div>` : '';
  }

  function renderCost(spot) {
    if (spot.cost === null || spot.cost === undefined) return '';
    const text = spot.cost === 0 ? '免费' : `约 ¥${spot.cost}`;
    return `<span class="spot-cost" title="${escapeHTML(spot.costNote || '')}（AI 估算）">${text}</span>`;
  }

  function renderAlts(alts, index) {
    if (!alts.length) return '';
    const buttons = alts.map(alt => `<button type="button" data-action="swap" data-index="${index}" data-alt="${encodeURIComponent(alt)}">${escapeHTML(alt)}</button>`).join('');
    return `<div class="alt-row"><span>换成</span>${buttons}</div>`;
  }

  function handleDocumentClick(event) {
    const chip = event.target.closest('[data-refine-chip]');
    if (chip && !state.busy) {
      $('#refineInput').value = chip.dataset.refineChip;
      refineCurrentTrip(chip.dataset.refineChip);
      return;
    }
    const target = event.target.closest('[data-action], [data-example]');
    if (!target) return;
    if (target.dataset.example) {
      applyExample(target.dataset.example);
      return;
    }
    const action = target.dataset.action;
    if (!action) return;
    const index = Number(target.dataset.index);
    const actions = {
      top: () => scrollTo({ top: 0, behavior: 'smooth' }),
      theme: toggleTheme,
      history: tools.openHistory,
      'close-history': tools.closeHistory,
      'cancel-plan': cancelPlan,
      'save-shared': saveSharedToMine,
      checklist: openChecklist,
      'checklist-toggle': () => toggleChecklistItem(target.dataset.id),
      'checklist-del': () => deleteChecklistItem(target.dataset.id),
      'export-md': () => tools.exportTrip('md'),
      'export-json': () => tools.exportTrip('json'),
      'export-ics': () => tools.exportTrip('ics'),
      print: () => window.print(),
      share: () => {
        if (!state.trip) return;
        window.XunjingTrack?.('open_share', state.trip.dest || '/');
        ShareImage.open(state.trip, {
          copyLink: tools.shareTrip,
          dayColor: MapView.dayColor,
          site: location.host,
          weather: dayName => dayForecast(state.trip, dayName)
        });
      },
      focus: () => focusSpot(index),
      'focus-origin': focusOrigin,
      'toggle-check': () => toggleSpotChecked(index),
      meta: () => openSpotMeta(index),
      'move-up': () => moveSpot(index, -1),
      'move-down': () => moveSpot(index, 1),
      food: () => openNearbyFood(index),
      'food-add': () => insertFoodSpot(Number(target.dataset.foodIndex)),
      edit: () => openEdit('edit', index),
      add: () => openEdit('add', index),
      delete: () => deleteSpot(index),
      swap: () => quickSwap(index, decodeURIComponent(target.dataset.alt || '')),
      'optimize-order': optimizeCurrentTrip,
      view: () => setView(target.dataset.view),
      day: () => selectDay(target.dataset.day),
      poi: () => SourceView.openDetail(index, Number(target.dataset.photo || 0))
    };
    Promise.resolve().then(() => actions[action]?.()).catch(err => setStatus('操作失败', err.message, true));
  }

  function toggleSpotChecked(index) {
    if (!state.trip?.spots[index]) return;
    const next = !state.trip.spots[index].checked;
    acceptTrip(model.patchSpot(state.trip, index, { checked: next }), { quiet: true, shared: state.isSharedView });
  }

  function openSpotMeta(index) {
    const spot = state.trip?.spots[index];
    if (!spot) return;
    state.metaIndex = index;
    $('#metaTitle').textContent = `${spot.name} · 记账与调整`;
    const daySelect = $('#metaDay');
    daySelect.replaceChildren(...Array.from({ length: Math.max(state.trip.days, 1) }, (_, i) => {
      const label = `第${i + 1}天`;
      return new Option(label, label);
    }));
    daySelect.value = spot.day;
    $('#metaPeriod').value = spot.period;
    $('#metaTime').value = /^\d{2}:\d{2}$/.test(spot.time || '') ? spot.time : '';
    $('#metaActualCost').value = Number.isFinite(spot.actualCost) ? String(spot.actualCost) : '';
    $('#metaNote').value = spot.note || '';
    $('#metaDialog').showModal();
  }

  function handleMetaClose() {
    if ($('#metaDialog').returnValue !== 'default' || state.metaIndex === null || !state.trip) return;
    const rawCost = $('#metaActualCost').value.trim();
    const actualCost = rawCost === '' ? null : Number(rawCost);
    const patch = {
      day: $('#metaDay').value,
      period: $('#metaPeriod').value,
      time: $('#metaTime').value || state.trip.spots[state.metaIndex].time,
      actualCost: Number.isFinite(actualCost) && actualCost >= 0 ? Math.round(actualCost) : null,
      note: $('#metaNote').value.trim()
    };
    acceptTrip(model.patchSpot(state.trip, state.metaIndex, patch), { quiet: true, shared: state.isSharedView });
    state.metaIndex = null;
    setStatus('已保存修改', '时间、花费与笔记已更新。');
  }

  function moveSpot(index, delta) {
    if (!state.trip) return;
    acceptTrip(model.moveSpot(state.trip, index, delta), { quiet: true, shared: state.isSharedView });
    setStatus('已调整顺序', '正在按新顺序补算路线。');
  }

  function optimizeCurrentTrip() {
    if (!state.trip) return;
    const beforeKm = state.trip.route?.totalKm || 0;
    const next = model.optimizeOrder(state.trip);
    const afterKm = next.route?.totalKm || 0;
    acceptTrip(next, { quiet: true, shared: state.isSharedView });
    const diff = Math.round((beforeKm - afterKm) * 10) / 10;
    setStatus('已完成顺路优化', diff > 0.1 ? `按每天真实坐标重排，直线里程减少约 ${diff} km。` : '当前路线已经比较顺路，已按时段整理。');
  }

  // 附近找吃的（高德周边搜索，零模型消耗）
  function openNearbyFood(index) {
    const spot = state.trip?.spots[index];
    if (!spot) return;
    if (!Account.ensure('登录后可以查询景点周边美食。')) return;
    state.foodIndex = index;
    state.foodItems = [];
    $('#foodTitle').textContent = `${spot.name} 附近吃什么`;
    $('#foodSub').textContent = '基于高德周边 1.2 公里高分餐厅，点“加入行程”无需消耗积分。';
    $('#foodKeyword').value = '';
    $('#foodList').replaceChildren();
    $('#foodDialog').showModal();
    loadNearbyFood(index, '');
  }

  async function loadNearbyFood(index, keywords) {
    const spot = state.trip?.spots[index];
    if (!spot) return;
    $('#foodStatus').textContent = '正在搜索周边高分餐厅…';
    $('#foodList').replaceChildren();
    try {
      const { items } = await ApiClient.nearbyFood({ lat: spot.lat, lng: spot.lng, keywords });
      state.foodItems = items || [];
      if (!state.foodItems.length) {
        $('#foodStatus').textContent = '周边 1.2 公里内暂未找到匹配的餐厅，可以换个关键词试试。';
        return;
      }
      $('#foodStatus').textContent = `找到 ${state.foodItems.length} 家附近餐厅：`;
      $('#foodList').replaceChildren(...state.foodItems.map((item, idx) => renderFoodCard(item, idx)));
    } catch (err) {
      $('#foodStatus').textContent = `搜索失败：${err.message}`;
    }
  }

  function renderFoodCard(item, idx) {
    const card = document.createElement('article');
    const photo = item.photos?.[0]?.url;
    card.className = `food-card${photo ? '' : ' no-photo'}`;
    const meta = [
      item.rating ? `<span class="poi-rating">★ ${escapeHTML(item.rating)}</span>` : '',
      item.cost ? `<span>人均 ¥${item.cost}</span>` : '',
      item.distance !== null ? `<span>距 ${item.distance}m</span>` : '',
      item.category ? `<span>${escapeHTML(item.category)}</span>` : ''
    ].filter(Boolean).join('');
    card.innerHTML = `
      ${photo ? `<img src="${escapeHTML(photo)}" alt="${escapeHTML(item.name)}" loading="lazy" referrerpolicy="no-referrer">` : ''}
      <div class="food-info">
        <h4>${escapeHTML(item.name)}</h4>
        <div class="food-meta">${meta}</div>
        ${item.address ? `<p class="food-addr">${escapeHTML(item.address)}</p>` : ''}
        <div class="food-actions">
          <button class="chip-btn" type="button" data-action="food-add" data-food-index="${idx}">+ 加入行程</button>
          ${item.href ? `<a class="nav-link" href="${escapeHTML(item.href)}" target="_blank" rel="noopener">高德详情</a>` : ''}
        </div>
      </div>`;
    return card;
  }

  function insertFoodSpot(foodIdx) {
    const item = state.foodItems[foodIdx];
    if (!item || state.foodIndex === null || !state.trip) return;
    const spot = {
      name: item.name,
      lat: item.lat,
      lng: item.lng,
      tag: item.category || '美食',
      icon: '🍜',
      desc: [item.rating ? `高德评分 ${item.rating}` : '', item.tags?.slice(0, 2).join('、') || item.address].filter(Boolean).join(' · ').slice(0, 40) || '周边美食',
      cost: item.cost,
      costNote: item.cost ? '餐饮人均' : '',
      located: 'amap',
      sources: [{
        id: 'amap',
        label: 'Amap',
        status: 'ok',
        query: item.name,
        name: item.name,
        rating: item.rating || '',
        cost: item.cost ? String(item.cost) : '',
        href: item.href || '',
        summary: [item.rating ? `评分 ${item.rating}` : '', item.cost ? `人均 ¥${item.cost}` : '', item.address].filter(Boolean).join(' · '),
        detail: {
          name: item.name,
          rating: item.rating || '',
          cost: item.cost ? String(item.cost) : '',
          openTime: item.openTime || '',
          tel: item.tel || '',
          address: item.address || '',
          area: item.area || '',
          city: item.city || '',
          category: item.category || '餐饮',
          tags: item.tags || [],
          photos: item.photos || []
        }
      }]
    };
    acceptTrip(model.insertAfter(state.trip, state.foodIndex, spot), { quiet: true, shared: state.isSharedView });
    $('#foodDialog').close();
    setStatus('已加入美食站点', `「${item.name}」已插入行程，并自动补算路段。`);
  }

  // 智能行前清单与预约提醒
  function openChecklist() {
    if (!state.trip) return;
    const items = PlannerCore.buildChecklist(state.trip, state.weather?.data?.casts || []);
    state.trip = { ...state.trip, checklist: items };
    renderChecklist(items);
    $('#checklistDialog').showModal();
  }

  function renderChecklist(items) {
    const done = items.filter(item => item.done).length;
    $('#checklistSub').textContent = `已完成 ${done} / ${items.length} 项（已结合天气与景点预约提醒自动整理）`;
    const groups = new Map();
    items.forEach(item => {
      const cat = item.category || '准备项';
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat).push(item);
    });
    $('#checklistBody').innerHTML = [...groups].map(([cat, list]) => `
      <section class="checklist-group">
        <h3>${escapeHTML(cat)}</h3>
        <div class="checklist-items">
          ${list.map(item => `
            <label class="checklist-item${item.done ? ' is-done' : ''}">
              <input type="checkbox" ${item.done ? 'checked' : ''} data-action="checklist-toggle" data-id="${escapeHTML(item.id)}">
              <span>${escapeHTML(item.text)}</span>
              ${item.custom ? `<button class="del-item" type="button" data-action="checklist-del" data-id="${escapeHTML(item.id)}" aria-label="删除">×</button>` : ''}
            </label>`).join('')}
        </div>
      </section>`).join('');
  }

  function saveChecklist(items) {
    if (!state.trip) return;
    const next = { ...state.trip, checklist: items };
    state.trip = next;
    if (!state.isSharedView) {
      TripStorage.saveTrip(next);
      tools.saveRemote(next);
    }
    renderChecklist(items);
  }

  function toggleChecklistItem(id) {
    if (!state.trip?.checklist) return;
    saveChecklist(state.trip.checklist.map(item => (item.id === id ? { ...item, done: !item.done } : item)));
  }

  function deleteChecklistItem(id) {
    if (!state.trip?.checklist) return;
    saveChecklist(state.trip.checklist.filter(item => item.id !== id));
  }

  function addChecklistItem() {
    const input = $('#checklistNewInput');
    const text = input.value.trim();
    if (!text || !state.trip) return;
    const items = state.trip.checklist || PlannerCore.buildChecklist(state.trip, state.weather?.data?.casts || []);
    saveChecklist([...items, { id: `custom-${Date.now()}`, category: '自定义', text, done: false, custom: true }]);
    input.value = '';
  }

  function applyExample(value) {
    const [dest, days, theme] = value.split('|');
    $('#destInput').value = dest;
    $('#daysInput').value = days;
    $('#daysInput').dispatchEvent(new Event('change'));
    $('#themeInput').value = theme;
    pulsePlanner();
    setStatus('已填入示例', `已选择「${dest} ${days} 日 · ${theme}」，点击「生成路线」即可开始规划。`);
  }

  function pulsePlanner() {
    const panel = $('#plannerForm');
    if (!panel) return;
    panel.classList.remove('pulse');
    void panel.offsetWidth;
    panel.classList.add('pulse');
  }

  function toggleTheme() {
    const isDark = document.documentElement.classList.toggle('dark');
    try { localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light'); } catch { /* 忽略 */ }
    syncThemeUI();
    MapView.refreshTheme();
  }

  function syncThemeUI() {
    const isDark = document.documentElement.classList.contains('dark');
    const button = $('#themeToggle');
    if (!button) return;
    const label = isDark ? '切换浅色模式' : '切换深色模式';
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(isDark));
    button.title = label;
  }

  function setView(view) {
    $('#workspace').dataset.view = view;
    document.querySelectorAll('.view-switch button').forEach(button => button.setAttribute('aria-selected', String(button.dataset.view === view)));
    if (view === 'map') MapView.refresh();
  }

  function isCompactLayout() {
    return getComputedStyle($('.view-switch')).display !== 'none';
  }

  function focusSpot(index) {
    if (isCompactLayout()) setView('map');
    setActiveCard(index);
    MapView.focus(index);
  }

  function focusOrigin() {
    if (isCompactLayout()) setView('map');
    MapView.focusOrigin();
  }

  function setActiveCard(index) {
    document.querySelectorAll('.spot-card').forEach(card => card.classList.toggle('active', Number(card.dataset.index) === index));
    document.querySelector(`.spot-card[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function openEdit(mode, index) {
    state.edit = { mode, index };
    const spot = state.trip?.spots[index];
    $('#editTitle').textContent = mode === 'edit' ? `替换 ${spot.name}` : `在 ${spot.name} 后加一站`;
    $('#editInput').value = '';
    $('#editDialog').showModal();
    $('#editInput').focus();
  }

  async function handleDialogClose() {
    if ($('#editDialog').returnValue !== 'default' || !state.edit) return;
    const name = $('#editInput').value.trim();
    if (!name) return;
    await replaceSpotByName(state.edit.mode, state.edit.index, name);
  }

  async function quickSwap(index, name) {
    await replaceSpotByName('edit', index, name);
  }

  async function replaceSpotByName(mode, index, name) {
    const trip = state.trip;
    if (!trip || !Account.ensure('登录后才能替换景点。')) return;
    setStatus('正在替换景点', `查询 ${name} 的坐标、简介和费用。`);
    setBusy(true);
    try {
      const reference = trip.spots[index];
      const { spot } = await ApiClient.spot({ dest: trip.dest, name, near: { lat: reference.lat, lng: reference.lng }, preferences: trip.preferences });
      if (state.trip !== trip) throw new Error('当前行程已切换，请在当前行程中重新操作');
      acceptTrip(model.replace(trip, { mode, index, name, candidates: [spot] }), { shared: state.isSharedView });
      setStatus('已更新景点', `${name} 已写入行程。`);
    } catch (err) {
      setStatus('替换失败', translateError(err), true);
    } finally {
      setBusy(false);
    }
  }

  function deleteSpot(index) {
    if (!state.trip) return;
    acceptTrip(model.update(state.trip, state.trip.spots.filter((_, itemIndex) => itemIndex !== index)), { shared: state.isSharedView });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(err => console.error('离线缓存注册失败', err));
  }

  function setStatus(title, message, isError = false) {
    $('#statusTitle').textContent = title;
    $('#statusText').textContent = message;
    $('#planProgressText').textContent = message;
    $('#statusCard').classList.toggle('error', isError);
  }

  function markSteps(done) {
    document.querySelectorAll('#steps li').forEach(item => item.classList.toggle('done', done.includes(item.dataset.step)));
  }

  function setBusy(isBusy) {
    state.busy = isBusy;
    document.querySelectorAll('#plannerForm button, #refineBar button, [data-example], [data-pick], .spot-actions button, .alt-row button').forEach(button => { button.disabled = isBusy; });
    NearbyView.setBusy(isBusy);
    syncTripActions();
    $('#plannerForm').setAttribute('aria-busy', String(isBusy));
    $('#statusCard').classList.toggle('busy', isBusy);
  }

  function syncTripActions() {
    const disabled = state.busy || !state.trip;
    document.querySelectorAll('[data-action="share"], [data-action="optimize-order"], [data-action="checklist"]').forEach(button => {
      button.disabled = disabled;
    });
  }

  function translateError(err) {
    const map = { BAD_REQUEST: '输入参数不对', INCOMPLETE_PLAN: 'AI 返回不完整', REQUEST_FAILED: '服务请求失败', INSUFFICIENT_POINTS: '积分不够', UNAUTHORIZED: '需要登录' };
    return `${map[err.code] || '请求失败'}：${err.message}`;
  }

  function escapeHTML(value) { return String(value || '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])); }
})();
