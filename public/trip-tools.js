(function (root) {
  'use strict';

  const $ = selector => document.querySelector(selector);

  function create(options) {
    return {
      renderHistory: () => renderHistory(options),
      openHistory: () => openHistory(options),
      closeHistory,
      exportTrip: type => exportTrip(options, type),
      shareTrip: () => shareTrip(options),
      loadSharedTrip: () => loadSharedTrip(options)
    };
  }

  function renderHistory(options) {
    try {
      const items = options.storage.readHistory();
      const list = $('#historyList');
      if (!items.length) {
        list.innerHTML = '<p class="history-item">空空如也，先生成一条路线。</p>';
        return;
      }
      list.replaceChildren(...items.map(trip => renderHistoryItem(options, trip)));
    } catch (err) {
      const message = document.createElement('p');
      message.className = 'history-item error';
      message.textContent = `历史档案读取失败：${err.message}`;
      $('#historyList').replaceChildren(message);
      options.setStatus('历史档案读取失败', err.message, true);
    }
  }

  function renderHistoryItem(options, trip) {
    const item = document.createElement('article');
    item.className = 'history-item';
    const title = document.createElement('h3');
    title.textContent = trip.title;
    const description = document.createElement('p');
    description.textContent = `${trip.dest} · ${trip.days ? `${trip.days} 天 · ` : ''}${trip.spots.length} 站`;
    const actions = document.createElement('div');
    actions.className = 'spot-actions';
    actions.append(
      actionButton({ label: '载入', onClick: () => loadHistory(options, trip), setStatus: options.setStatus }),
      actionButton({ label: '重命名', onClick: () => renameHistory(options, trip), setStatus: options.setStatus }),
      actionButton({ label: '删除', onClick: () => deleteHistory(options, trip), setStatus: options.setStatus })
    );
    item.append(title, description, actions);
    return item;
  }

  function renameHistory(options, trip) {
    const answer = prompt('新标题', trip.title);
    if (answer === null) return;
    const title = answer.trim();
    if (!title) throw new Error('标题不能为空');
    options.storage.renameTrip(trip.id, title);
    const current = options.getTrip();
    if (current?.id === trip.id) options.onLoad({ ...current, title });
    renderHistory(options);
  }

  function openHistory(options) {
    renderHistory(options);
    $('#drawerScrim').classList.remove('hidden');
    $('#historyDrawer').classList.add('open');
    $('#historyDrawer').setAttribute('aria-hidden', 'false');
    $('#historyDrawer').inert = false;
    $('#historyDrawer button').focus();
  }

  async function exportTrip(options, type) {
    const trip = options.getTrip();
    if (!trip) return;
    if (type === 'md') {
      await navigator.clipboard.writeText(options.exporters.toMarkdown(trip));
      options.setStatus('已复制 Markdown', '行程已经写入剪贴板。');
      return;
    }
    const calendar = type === 'ics';
    const ext = calendar ? 'ics' : 'json';
    const defaultDate = trip.startDate || new Date().toISOString().slice(0, 10);
    const startDate = calendar ? prompt('出发日期（YYYY-MM-DD）', defaultDate) : undefined;
    if (calendar && startDate === null) return;
    downloadText({ filename: `${trip.dest}-行程.${ext}`, mime: calendar ? 'text/calendar' : 'application/json', text: calendar ? options.exporters.toICS(trip, { startDate }) : options.exporters.toJSON(trip) });
    options.setStatus('已导出', `${ext.toUpperCase()} 文件已生成。`);
  }

  // 优先存到服务端换短链接（?s=ID）；服务端不可用时退回把整份行程编码进链接
  async function shareTrip(options) {
    const trip = options.getTrip();
    if (!trip) return;
    const url = new URL(location.pathname, location.origin);
    try {
      const { id } = await options.api.share(trip);
      url.searchParams.set('s', id);
    } catch {
      const bytes = new TextEncoder().encode(JSON.stringify(trip));
      url.searchParams.set('trip', btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')));
    }
    await navigator.clipboard.writeText(url.href);
    options.setStatus('已复制分享链接', '链接已写入剪贴板。');
    return url.href;
  }

  async function loadSharedTrip(options) {
    const params = new URLSearchParams(location.search);
    const id = params.get('s');
    if (id) {
      try {
        options.onLoad((await options.api.loadShare(id)).trip);
        options.setStatus('已载入分享行程', '分享链接里的行程已打开。');
      } catch (err) {
        options.setStatus('分享链接无效', err.message, true);
      }
      return;
    }
    const raw = params.get('trip');
    if (!raw) return;
    try {
      const bytes = Uint8Array.from(atob(raw), char => char.charCodeAt(0));
      options.onLoad(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      options.setStatus('已载入分享行程', '分享链接里的行程已打开。');
    } catch (err) {
      options.setStatus('分享链接无效', err.message, true);
    }
  }

  function actionButton(options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = options.label;
    button.addEventListener('click', async () => {
      try {
        await options.onClick();
      } catch (err) {
        options.setStatus(`${options.label}失败`, err.message, true);
      }
    });
    return button;
  }

  function loadHistory(options, trip) {
    options.onLoad(trip);
    closeHistory();
    location.hash = '#workspace';
  }

  function deleteHistory(options, trip) {
    options.storage.deleteTrip(trip.id);
    renderHistory(options);
  }

  function closeHistory() {
    const drawer = $('#historyDrawer');
    if (drawer.contains(document.activeElement)) document.querySelector('[data-action="history"]').focus();
    $('#drawerScrim').classList.add('hidden');
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    drawer.inert = true;
  }

  function downloadText(options) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([options.text], { type: options.mime }));
    link.download = options.filename;
    try {
      link.click();
    } finally {
      URL.revokeObjectURL(link.href);
    }
  }

  root.TripTools = { create };
})(window);
