(function (root) {
  'use strict';

  const SOURCE_LABELS = {
    amap: '高德地图',
    xiaohongshu: '小红书',
    dianping: '大众点评'
  };
  // 大众点评站内搜索必须带城市 ID（见 dianping-cities.js）；表里没有的城市才退回必应搜索大众点评页面
  const DIANPING_CITY_IDS = root.DIANPING_CITY_IDS || {};
  const DIANPING_CITY_NAMES = Object.keys(DIANPING_CITY_IDS);
  const keyword = (spot, dest) => [dest, spot.name].filter(Boolean).join(' ');
  const SEARCH_LINKS = {
    xiaohongshu: (spot, dest) => `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(keyword(spot, dest))}`,
    dianping: (spot, dest) => {
      const city = dianpingCity(dest) || dianpingCity(findDetail(spot)?.detail?.city);
      if (city) return `https://www.dianping.com/search/keyword/${DIANPING_CITY_IDS[city]}/0_${encodeURIComponent(spot.name)}`;
      return `https://cn.bing.com/search?q=${encodeURIComponent(`site:dianping.com ${keyword(spot, dest)}`)}`;
    }
  };
  // 先用用户填的目的地（如“婺源”比高德的“上饶市”更准），再用高德返回的所属城市；
  // 多个城市名都出现时取最靠前的，如“北京朝阳”取北京
  function dianpingCity(text) {
    const value = String(text || '');
    let best = null;
    DIANPING_CITY_NAMES.forEach(name => {
      const at = value.indexOf(name);
      if (at !== -1 && (!best || at < best.at || (at === best.at && name.length > best.name.length))) best = { name, at };
    });
    return best?.name || '';
  }

  const TIPS_STORAGE_KEY = 'xunjing_spot_tips';
  const TIPS_CACHE_LIMIT = 150;

  let current = { spots: [], dest: '' };
  let openToken = 0;

  function render(trip) {
    const timeline = document.querySelector('#timeline');
    if (!timeline || !trip?.spots?.length) return;
    timeline.querySelectorAll('.source-strip, .poi').forEach(item => item.remove());
    const spots = trip.spots.map(spot => ({ ...spot, sources: (spot.sources || []).map(source => withSearchLink(source, spot, trip.dest)) }));
    current = { spots, dest: trip.dest };
    spots.forEach((spot, index) => {
      const amap = findDetail(spot);
      if (amap) appendPoi(index, amap.detail);
      appendSources(index, spot.sources.filter(source => source.status !== 'unconfigured' && source !== amap));
    });
    renderNotice(spots);
  }

  function findDetail(spot) {
    return spot.sources.find(source => source.id === 'amap' && source.status === 'ok' && source.detail);
  }

  // 高德图片服务支持按尺寸裁剪，卡片只加载小图
  function photoUrl(url, width, height) {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new TypeError('图片链接必须使用 HTTP 或 HTTPS');
    if (parsed.hostname.endsWith('autonavi.com') && width) {
      Object.entries({ operate: 'merge', w: width, h: height, position: 5 }).forEach(([key, value]) => parsed.searchParams.set(key, value));
    }
    return parsed.href;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function photoButton(index, photoIndex, photo, size) {
    const button = el('button', 'poi-thumb');
    button.type = 'button';
    button.dataset.action = 'poi';
    button.dataset.index = index;
    button.dataset.photo = photoIndex;
    const image = el('img');
    image.src = photoUrl(photo.url, size[0], size[1]);
    image.alt = photo.title || '景点图片';
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    button.append(image);
    return button;
  }

  function facts(detail, withOpenTime = true) {
    return [
      detail.rating && ['poi-rating', `★ ${detail.rating}`],
      detail.cost && ['', `人均 ¥${detail.cost}`],
      withOpenTime && detail.openTime && ['poi-time', detail.openTime],
      detail.category && ['', detail.category]
    ].filter(Boolean).map(([className, text]) => Object.assign(el('span', className, text), { title: text }));
  }

  function appendPoi(index, detail) {
    const card = document.querySelector(`.spot-card[data-index="${index}"]`);
    if (!card) return;
    const block = el('div', 'poi');
    if (detail.photos?.length) {
      const thumbs = el('div', 'poi-thumbs');
      thumbs.append(...detail.photos.map((photo, photoIndex) => photoButton(index, photoIndex, photo, [240, 180])));
      block.append(thumbs);
    }
    const info = el('div', 'poi-info');
    const row = el('div', 'poi-facts');
    row.append(...facts(detail));
    info.append(row);
    if (detail.tags?.length) info.append(el('p', 'poi-tags', detail.tags.slice(0, 4).join(' · ')));
    const more = el('button', 'poi-more', '详情与游玩参考');
    more.type = 'button';
    more.dataset.action = 'poi';
    more.dataset.index = index;
    info.append(more);
    block.append(info);
    card.querySelector('.spot-desc')?.after(block);
  }

  function openDetail(index, photoIndex = 0) {
    const spot = current.spots[index];
    const dialog = document.querySelector('#poiDialog');
    if (!spot || !dialog) return;
    const detail = findDetail(spot)?.detail || {};
    const body = document.querySelector('#poiBody');
    const head = el('header', 'poi-head');
    const titles = el('div');
    titles.append(el('p', 'eyebrow', [detail.category, detail.area].filter(Boolean).join(' · ') || spot.tag || '景点'), Object.assign(el('h2', '', detail.name || spot.name), { id: 'poiTitle' }));
    titles.append(el('p', 'poi-sub', `行程：${spot.day} ${spot.period} · ${spot.name}`));
    const close = el('button', 'icon-btn poi-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', '关闭');
    close.dataset.close = '';
    head.append(titles, close);
    const nodes = [head];
    const photos = detail.photos || [];
    if (photos.length) {
      const selected = photos[Math.min(photoIndex, photos.length - 1)];
      const hero = el('figure', 'poi-hero');
      const image = el('img');
      image.src = photoUrl(selected.url);
      image.alt = selected.title || detail.name || '景点图片';
      image.referrerPolicy = 'no-referrer';
      hero.append(image);
      if (selected.title) hero.append(el('figcaption', '', selected.title));
      nodes.push(hero);
      if (photos.length > 1) {
        const strip = el('div', 'poi-strip');
        strip.append(...photos.map((photo, itemIndex) => {
          const button = photoButton(index, itemIndex, photo, [160, 120]);
          button.setAttribute('aria-current', String(photo === selected));
          return button;
        }));
        nodes.push(strip);
      }
    }
    const summary = el('div', 'poi-facts poi-facts-lg');
    summary.append(...facts(detail, false));
    if (summary.childNodes.length) nodes.push(summary);
    const list = el('dl', 'poi-list');
    [['预计花费', formatSpotCost(spot)], ['开放时间', detail.openTime], ['地址', detail.address], ['电话', detail.tel], ['商圈', detail.area]].forEach(([label, value]) => {
      if (value) list.append(el('dt', '', label), el('dd', '', value));
    });
    if (list.childNodes.length) nodes.push(list);
    if (detail.tags?.length) {
      const tags = el('div', 'poi-tag-list');
      tags.append(...detail.tags.map(tag => el('span', '', tag)));
      nodes.push(tags);
    }
    const token = ++openToken;
    nodes.push(renderTips(spot, detail, token));
    const links = el('footer', 'poi-links');
    links.append(...spot.sources.filter(source => source.href).map(source => {
      const link = renderSource(source);
      link.textContent = source.id === 'amap' ? '在高德地图打开' : buildText(source);
      return link;
    }));
    nodes.push(links);
    body.replaceChildren(...nodes);
    if (!dialog.open) dialog.showModal();
  }

  function formatSpotCost(spot) {
    if (spot.cost === null || spot.cost === undefined) return '';
    const amount = spot.cost === 0 ? '免费' : `约 ¥${spot.cost} / 人`;
    return spot.costNote && spot.costNote !== '免费' ? `${amount}（${spot.costNote}，AI 估算）` : `${amount}（AI 估算）`;
  }

  // 游玩参考由模型整理，不是用户评论；结果缓存在浏览器里，同一景点不重复请求
  function readTipsCache() {
    try { return JSON.parse(localStorage.getItem(TIPS_STORAGE_KEY) || '{}') || {}; } catch { return {}; }
  }

  function saveTips(cacheKey, tips) {
    try {
      const cache = readTipsCache();
      delete cache[cacheKey];
      cache[cacheKey] = tips;
      const keys = Object.keys(cache);
      keys.slice(0, Math.max(0, keys.length - TIPS_CACHE_LIMIT)).forEach(key => delete cache[key]);
      localStorage.setItem(TIPS_STORAGE_KEY, JSON.stringify(cache));
    } catch (error) { console.error('游玩参考缓存失败', error); }
  }

  function renderTips(spot, detail, token) {
    const section = el('section', 'poi-review');
    const head = el('div', 'poi-review-head');
    head.append(el('h3', '', '游玩参考'), el('span', 'poi-badge', 'AI 整理 · 非真实用户评论'));
    const content = el('div', 'poi-review-body');
    section.append(head, content);
    // 新行程在生成时已带上游玩参考；旧行程或整理失败的景点才在这里补请求
    const cacheKey = `${current.dest}|${spot.name}`;
    const cached = spot.tips || readTipsCache()[cacheKey];
    if (cached) fillTips(content, cached);
    else loadTips(content, { dest: current.dest, name: spot.name, category: detail.category || spot.tag || '' }, cacheKey, token);
    return section;
  }

  async function loadTips(content, input, cacheKey, token) {
    // 没登录不请求，免得一打开详情就弹登录框
    if (root.Account && !root.Account.user) {
      const login = el('button', 'chip-btn', '登录');
      login.type = 'button';
      login.dataset.account = 'login';
      content.replaceChildren(el('p', 'poi-review-loading', '登录后可以查看 AI 整理的游玩参考。'), login);
      return;
    }
    content.replaceChildren(el('p', 'poi-review-loading', '正在用当前模型整理游玩参考…'));
    try {
      const { tips } = await root.ApiClient.tips(input);
      saveTips(cacheKey, tips);
      if (token === openToken) fillTips(content, tips);
    } catch (error) {
      if (token !== openToken) return;
      const retry = el('button', 'chip-btn', '重试');
      retry.type = 'button';
      retry.addEventListener('click', () => loadTips(content, input, cacheKey, token));
      const message = el('p', 'poi-review-error', `整理失败：${error.message}`);
      content.replaceChildren(message, retry);
    }
  }

  function fillTips(content, tips) {
    const nodes = [];
    if (tips.summary) nodes.push(el('p', 'poi-review-summary', tips.summary));
    const facts = el('div', 'poi-review-facts');
    [['建议时长', tips.duration], ['推荐时段', tips.bestTime], ['适合', tips.suitable]].forEach(([label, value]) => {
      if (!value) return;
      const item = el('span');
      item.append(el('b', '', label), document.createTextNode(value));
      facts.append(item);
    });
    if (facts.childNodes.length) nodes.push(facts);
    [['亮点', tips.highlights, 'good'], ['注意', tips.tips, 'warn']].forEach(([label, items, tone]) => {
      if (!items?.length) return;
      const list = el('ul', `poi-review-list ${tone}`);
      list.setAttribute('aria-label', label);
      list.append(...items.map(item => el('li', '', item)));
      nodes.push(list);
    });
    nodes.push(el('p', 'poi-review-note', '由 AI 根据公开常识整理，可能不准确；真实评价请点下方小红书、大众点评查看。'));
    content.replaceChildren(...nodes);
  }

  function bindDialog() {
    const dialog = document.querySelector('#poiDialog');
    if (!dialog || dialog.dataset.bound) return;
    dialog.dataset.bound = 'true';
    dialog.addEventListener('click', event => {
      if (event.target === dialog || event.target.closest('[data-close]')) dialog.close();
    });
    // 缩略图条横向滚动：鼠标滚轮上下滚时也能左右翻
    document.addEventListener('wheel', event => {
      const strip = event.target.closest?.('.poi-thumbs, .poi-strip');
      if (!strip || Math.abs(event.deltaX) > Math.abs(event.deltaY) || strip.scrollWidth <= strip.clientWidth) return;
      const atStart = strip.scrollLeft <= 0 && event.deltaY < 0;
      const atEnd = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1 && event.deltaY > 0;
      if (atStart || atEnd) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    }, { passive: false });
  }

  // 没有接口数据时，用官方站内搜索链接代替，点开即可看真实笔记和评价
  function withSearchLink(source, spot, dest) {
    if (source.href || !SEARCH_LINKS[source.id]) return source;
    const href = SEARCH_LINKS[source.id](spot, dest);
    if (!href) return source;
    return { ...source, href, status: source.status === 'unconfigured' ? 'search' : source.status };
  }

  // 未配置的数据源在整份行程里只提示一次，不在每张卡片上重复
  function renderNotice(spots) {
    const notice = document.querySelector('#sourceNotice');
    if (!notice) return;
    const ids = new Set(spots.flatMap(spot => (spot.sources || []).filter(source => source.status === 'unconfigured').map(source => source.id)));
    const labels = [...ids].map(id => SOURCE_LABELS[id] || id);
    const hint = ids.has('amap') ? '高德 Key 可在“模型与数据源配置”中填写，' : '';
    const errors = new Set(spots.flatMap(spot => (spot.sources || []).filter(source => source.status === 'error').map(source => source.summary)).filter(Boolean));
    const lines = [labels.length ? `未接入数据源：${labels.join('、')}。${hint}景点信息仅来自 AI 生成。` : '', ...errors];
    notice.textContent = lines.filter(Boolean).join(' ');
    notice.classList.toggle('hidden', !notice.textContent);
  }

  function appendSources(index, sources) {
    const card = document.querySelector(`.spot-card[data-index="${index}"]`);
    if (!card || !sources.length) return;
    const container = document.createElement('div');
    container.className = 'source-strip';
    container.replaceChildren(...sources.map(renderSource));
    card.querySelector('.spot-actions')?.before(container);
  }

  function renderSource(source) {
    const link = document.createElement('a');
    link.className = `source-pill source-${source.status || 'unknown'}`;
    if (source.href) {
      const url = new URL(source.href);
      if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError('来源链接必须使用 HTTP 或 HTTPS');
      link.href = url.href;
    } else link.href = '#';
    link.target = source.href ? '_blank' : '_self';
    link.rel = 'noreferrer';
    link.textContent = buildText(source);
    link.title = source.status === 'search' ? `打开${SOURCE_LABELS[source.id]}站内搜索` : source.summary || source.query || '';
    return link;
  }

  function buildText(source) {
    const label = SOURCE_LABELS[source.id] || source.label || '来源';
    if (source.rating || source.cost) return [label, source.rating, source.cost && `人均¥${source.cost}`].filter(Boolean).join(' ');
    if (source.status === 'search') return `${label}搜一搜`;
    if (source.status === 'ok') return `${label} 已连接`;
    if (source.status === 'unconfigured') return `${label} 未配置`;
    if (source.status === 'empty') return `${label} 无结果`;
    if (source.status === 'error') return `${label} 异常`;
    return label;
  }

  if (typeof document.addEventListener === 'function') document.addEventListener('DOMContentLoaded', bindDialog);

  root.SourceView = { render, openDetail };
})(window);
