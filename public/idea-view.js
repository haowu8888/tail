(function (root) {
  'use strict';

  const ORIGIN_KEY = 'xunjing_origin';
  const $ = selector => document.querySelector(selector);
  const state = { ideas: [], shown: [], busy: false, input: null };
  let api;
  let onPick = () => {};

  // 首页“推荐去哪玩”：和“我有目的地”共用节奏、预算、主题、交通和出发日期
  function init(options) {
    api = options.api;
    onPick = options.onPick;
    try { $('#originInput').value = localStorage.getItem(ORIGIN_KEY) || ''; } catch { /* 无痕模式读不到本地存储 */ }
    document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => setMode(button.dataset.mode)));
    $('#ideasForm').addEventListener('submit', event => {
      event.preventDefault();
      suggest(false);
    });
    $('#moreIdeas').addEventListener('click', () => suggest(true));
    $('#ideaGrid').addEventListener('click', event => {
      const button = event.target.closest('[data-pick]');
      if (!button) return;
      setMode('plan');
      onPick(state.ideas[Number(button.dataset.pick)]);
    });
  }

  function setMode(mode) {
    const ideas = mode === 'ideas';
    if (ideas) $('#ideaDaysInput').value = $('#daysInput').value;
    document.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.mode === mode)));
    $('#plannerForm').classList.toggle('hidden', ideas);
    $('.example-strip').classList.toggle('hidden', ideas);
    $('#ideasForm').classList.toggle('hidden', !ideas);
    $('#ideaResults').classList.toggle('hidden', !ideas || (!state.ideas.length && !state.busy && !$('#ideaStatus').textContent));
    (ideas ? $('#originInput') : $('#destInput')).focus();
  }

  // more：换一批，排除已经推荐过的目的地
  async function suggest(more) {
    if (state.busy || !root.Account.ensure('登录后才能让 AI 推荐目的地。')) return;
    if (!more) state.shown = [];
    const input = { ...readInput(), exclude: state.shown };
    try { localStorage.setItem(ORIGIN_KEY, input.origin); } catch { /* 忽略 */ }
    setBusy(true, more);
    const stopLoading = Loading.start(more ? $('#moreIdeas') : $('#ideasForm .primary-btn'), more ? '换一批中…' : '推荐中…');
    if (!more || !state.ideas.length) renderSkeletons();
    showStatus(`正在根据${input.startDate ? '出发日期' : '当前季节'}、${input.days} 天和你的偏好挑目的地，大约 10～30 秒…`);
    try {
      const data = await api.ideas(input);
      state.ideas = data.ideas;
      state.input = input;
      state.shown = [...new Set([...state.shown, ...data.ideas.map(idea => idea.name)])];
      render(data.ideas, input);
      const notes = ['AI 推荐，出发前请核实交通、票价和开放情况'];
      if (data.notice) notes.push(`距离和天气没查到：${data.notice}`);
      else if (!api.hasAmapKey()) notes.push('管理员在后台配置高德 Key 后会显示真实距离和天气');
      showStatus(notes.join('。'));
    } catch (err) {
      showStatus(`推荐失败：${err.message}`, true);
      // 骨架卡换回上一批结果
      if (state.input) render(state.ideas, state.input);
      else $('#ideaGrid').replaceChildren();
    } finally {
      stopLoading();
      setBusy(false);
    }
  }

  function readInput() {
    return {
      origin: $('#originInput').value.trim(),
      days: Number($('#ideaDaysInput').value),
      startDate: $('#dateInput').value || undefined,
      scope: $('#ideaScopeInput').value,
      wish: $('#wishInput').value.trim(),
      preferences: {
        pace: $('#paceInput').value,
        budget: $('#budgetInput').value,
        theme: $('#themeInput').value,
        transport: $('#transportInput').value
      }
    };
  }

  function render(ideas, input) {
    $('#ideaGrid').replaceChildren(...ideas.map((idea, index) => renderCard(idea, index, input)));
  }

  function renderCard(idea, index, input) {
    const card = document.createElement('article');
    card.className = 'idea-card';
    const facts = [
      idea.transport && ['🚄', idea.transport],
      idea.km && input.origin && ['📏', `距${input.origin}约 ${idea.km.toLocaleString('zh-CN')} km`],
      idea.days && ['🗓', `建议玩 ${idea.days} 天`],
      idea.budget && ['💰', `人均约 ¥${idea.budget.toLocaleString('zh-CN')}（含往返）`],
      ...(idea.weather || []).slice(0, 2).map(cast => [weatherIcon(cast.day), `${shortDate(cast.date)} ${cast.day === cast.night || !cast.night ? cast.day : `${cast.day}转${cast.night}`} ${cast.low}~${cast.high}℃`])
    ].filter(Boolean);
    const sub = [idea.region, idea.bestFor && `适合${idea.bestFor.replace(/^适合/, '')}`].filter(Boolean).join(' · ');
    const search = `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(`${idea.name} 旅游攻略`)}`;
    card.innerHTML = `
      <div class="idea-top"><span class="idea-icon" aria-hidden="true">${escapeHTML(idea.icon)}</span><div><h3>${escapeHTML(idea.name)}</h3>${sub ? `<small>${escapeHTML(sub)}</small>` : ''}</div></div>
      ${idea.summary ? `<p class="idea-summary">${escapeHTML(idea.summary)}</p>` : ''}
      ${idea.reasons.length ? `<ul class="idea-reasons">${idea.reasons.map(reason => `<li>${escapeHTML(reason)}</li>`).join('')}</ul>` : ''}
      <div class="idea-facts">${facts.map(([icon, label]) => `<span><b aria-hidden="true">${icon}</b>${escapeHTML(label)}</span>`).join('')}</div>
      ${idea.caution ? `<p class="idea-caution">⚠️ ${escapeHTML(idea.caution)}</p>` : ''}
      <div class="idea-actions">
        <button class="primary-btn" type="button" data-pick="${index}">就去这，生成行程</button>
        <a href="${search}" target="_blank" rel="noopener">小红书看看</a>
      </div>`;
    return card;
  }

  function weatherIcon(text) {
    if (/雪/.test(text)) return '❄️';
    if (/雨/.test(text)) return '🌧️';
    return /晴/.test(text) ? '☀️' : '⛅';
  }

  function shortDate(iso) {
    const [, month, day] = iso.split('-').map(Number);
    return `${month}/${day}`;
  }

  function showStatus(message, isError = false) {
    $('#ideaStatus').textContent = message;
    $('#ideaStatus').classList.toggle('error', isError);
    $('#ideaResults').classList.remove('hidden');
  }

  // more：换一批时保留旧卡片变淡；新推荐换成骨架卡，“换一批”按钮先藏起来
  function setBusy(isBusy, more = false) {
    state.busy = isBusy;
    document.querySelectorAll('#ideasForm button, #moreIdeas, [data-pick]').forEach(button => { button.disabled = isBusy; });
    $('#ideasForm').setAttribute('aria-busy', String(isBusy));
    $('#ideaGrid').classList.toggle('loading', isBusy && more);
    $('#moreIdeas').classList.toggle('hidden', !state.ideas.length || (isBusy && !more));
  }

  function renderSkeletons() {
    $('#ideaGrid').replaceChildren(...Array.from({ length: 3 }, () => {
      const card = document.createElement('div');
      card.className = 'idea-card idea-skeleton';
      card.setAttribute('aria-hidden', 'true');
      card.innerHTML = '<i class="sk-head"></i><i></i><i class="sk-short"></i><i class="sk-chips"></i><i class="sk-btn"></i>';
      return card;
    }));
  }

  function escapeHTML(value) { return String(value || '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])); }

  root.IdeaView = { init };
})(window);
