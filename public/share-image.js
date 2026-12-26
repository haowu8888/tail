(function (root) {
  'use strict';

  // 行程分享图：用 canvas 画一张长图，可保存、复制或通过系统分享发出去
  const WIDTH = 1080;
  const PAD = 64;
  const FONT = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif';
  const COLORS = { bg: '#f6f1e7', card: '#fffdf8', ink: '#1f2a24', muted: '#6b726c', line: '#e4dccd', brand: '#1f7a5a', accent: '#c8742c' };
  const PERIOD_LABELS = { 上午: '上午', 下午: '下午', 晚上: '晚上' };
  // 路线图：高德瓦片允许跨域，可以直接画进 canvas；瓦片加载失败时只画路线
  const MAP_HEIGHT = 620;
  const TILE_SIZE = 256;
  const TILE_URL = (x, y, z) => `https://webrd0${1 + (x + y) % 4}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${x}&y=${y}&z=${z}`;
  const TILE_TIMEOUT_MS = 6000;
  const LEG_ICONS = { walk: '🚶 步行', transit: '🚇 公交', taxi: '🚕 打车', drive: '🚗 自驾' };
  const STAY_HEIGHT = 64;

  let state = { blob: null, url: '', trip: null, options: null };

  async function draw(trip, options = {}) {
    const days = groupDays(trip);
    const budget = options.budget || null;
    const rowHeight = 136;
    const dayHead = 84;
    const located = trip.spots.filter(root.PlannerCore.isValidCoordinate);
    const mapHeight = located.length ? MAP_HEIGHT + 40 : 0;
    const stays = root.PlannerCore.normalizeStays(trip.stays);
    const tripOrigin = root.PlannerCore.normalizeOrigin(trip.origin);
    const hasOriginPoint = Boolean(tripOrigin && root.PlannerCore.isValidCoordinate(tripOrigin));
    days.forEach(day => {
      day.stay = stays.find(stay => stay.day === day.name) || null;
      day.legs = day.spots.map((spot, index) => {
        if (index) return legBetween(trip, day.spots[index - 1], spot);
        if (day.name === '第1天' && hasOriginPoint) return trip.legs?.[root.PlannerCore.originLegKey(spot)] || null;
        return null;
      });
      const expectedLegs = day.name === '第1天' && hasOriginPoint ? day.legs : day.legs.slice(1);
      day.minutes = expectedLegs.length && expectedLegs.every(Boolean) ? expectedLegs.reduce((sum, leg) => sum + (leg.minutes || 0), 0) : null;
      day.forecast = options.weather ? options.weather(day.name) : {};
    });
    const height = 372 + mapHeight + days.reduce((sum, day) => sum + dayHead + day.spots.length * rowHeight + (day.stay ? STAY_HEIGHT : 0) + 64, 0) + (budget ? 130 : 0) + 110;
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, WIDTH, height);

    // 头部
    const gradient = ctx.createLinearGradient(0, 0, WIDTH, 320);
    gradient.addColorStop(0, '#1f7a5a');
    gradient.addColorStop(1, '#2f5d7c');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, WIDTH, 320);
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.font = `600 30px ${FONT}`;
    ctx.fillText('寻境 · 智能旅行手账', PAD, 92);
    ctx.fillStyle = '#fff';
    ctx.font = `800 68px ${FONT}`;
    ctx.fillText(clip(ctx, trip.title || `${trip.dest} 行程`, WIDTH - PAD * 2), PAD, 182);
    const km = days.reduce((sum, day) => sum + day.km, 0);
    const allTimed = days.every(day => day.minutes !== null || day.spots.length < 2);
    const minutes = days.reduce((sum, day) => sum + (day.minutes || 0), 0);
    const routeText = allTimed && minutes ? `路上约 ${root.PlannerCore.formatMinutes(minutes)}` : km ? `直线约 ${Math.round(km * 10) / 10} km` : '';
    const meta = [budget ? `人均约 ¥${formatMoney(budget.total)}` : '', `${trip.days} 天 ${trip.spots.length} 站`, routeText].filter(Boolean);
    let x = PAD;
    ctx.font = `700 30px ${FONT}`;
    meta.forEach(text => {
      const w = ctx.measureText(text).width + 40;
      roundRect(ctx, x, 222, w, 56, 28, 'rgba(255,255,255,0.18)');
      ctx.fillStyle = '#fff';
      ctx.fillText(text, x + 20, 261);
      x += w + 14;
    });

    let y = 372;
    if (located.length) {
      await drawRouteMap(ctx, days, { x: PAD - 16, y: y - 20, w: WIDTH - (PAD - 16) * 2, h: MAP_HEIGHT }, options.dayColor, hasOriginPoint ? tripOrigin : null);
      y += mapHeight;
    }

    // 每天的行程
    days.forEach(day => {
      const color = options.dayColor ? options.dayColor(day.name) : COLORS.brand;
      const cardHeight = dayHead + day.spots.length * rowHeight + (day.stay ? STAY_HEIGHT : 0) + 24;
      roundRect(ctx, PAD - 16, y - 20, WIDTH - (PAD - 16) * 2, cardHeight, 28, COLORS.card);
      roundRect(ctx, PAD + 8, y + 4, 128, 48, 24, color);
      ctx.fillStyle = '#fff';
      ctx.font = `800 28px ${FONT}`;
      ctx.fillText(day.name, PAD + 30, y + 39);
      const dayRoute = day.minutes !== null ? ` · 路上约 ${root.PlannerCore.formatMinutes(day.minutes)}` : day.km ? ` · 直线约 ${day.km} km` : '';
      ctx.fillStyle = COLORS.muted;
      ctx.font = `600 26px ${FONT}`;
      ctx.textAlign = 'right';
      ctx.fillText(`${day.spots.length} 站${dayRoute}`, WIDTH - PAD - 8, y + 38);
      ctx.textAlign = 'left';
      const { date, weather, temp, wet } = day.forecast || {};
      const dateText = [date, weather ? `${wet ? '🌧' : weather.includes('晴') ? '☀️' : '⛅'} ${weather} ${temp}` : ''].filter(Boolean).join('  ');
      if (dateText) {
        ctx.fillStyle = wet ? '#2f6fdf' : COLORS.ink;
        ctx.font = `700 26px ${FONT}`;
        ctx.fillText(clip(ctx, dateText, 420), PAD + 156, y + 38);
      }
      y += dayHead;
      day.spots.forEach((spot, index) => {
        const top = y;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(PAD + 32, top + 54, 20, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = `800 22px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.fillText(String(index + 1), PAD + 32, top + 62);
        ctx.textAlign = 'left';
        if (index < day.spots.length - 1) {
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.35;
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.moveTo(PAD + 32, top + 78);
          ctx.lineTo(PAD + 32, top + rowHeight + 30);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        const left = PAD + 76;
        const costText = spotCostText(spot);
        ctx.font = `700 26px ${FONT}`;
        const costWidth = costText ? ctx.measureText(costText).width : 0;
        ctx.fillStyle = COLORS.muted;
        ctx.font = `600 24px ${FONT}`;
        const leg = day.legs[index];
        const legText = leg ? `  ·  ${LEG_ICONS[leg.mode] || '前往'}约 ${root.PlannerCore.formatMinutes(leg.minutes || 1)}${leg.cost ? ` ¥${leg.cost}` : ''}${leg.summary ? `（${leg.summary}）` : ''}` : '';
        ctx.fillText(clip(ctx, `${PERIOD_LABELS[spot.period] || spot.period} ${spot.time && spot.time !== '自定义' ? spot.time : ''}`.trim() + legText, WIDTH - PAD - left - 8), left, top + 24);
        ctx.fillStyle = COLORS.ink;
        ctx.font = `800 34px ${FONT}`;
        ctx.fillText(clip(ctx, spot.name, WIDTH - PAD - left - costWidth - 24), left, top + 68);
        if (costText) {
          ctx.fillStyle = spot.cost === 0 ? COLORS.brand : COLORS.accent;
          ctx.font = `700 26px ${FONT}`;
          ctx.textAlign = 'right';
          ctx.fillText(costText, WIDTH - PAD - 8, top + 66);
          ctx.textAlign = 'left';
        }
        const desc = spot.tips?.summary || spot.desc;
        if (desc) {
          ctx.fillStyle = COLORS.muted;
          ctx.font = `500 24px ${FONT}`;
          ctx.fillText(clip(ctx, desc, WIDTH - PAD - left - 8), left, top + 106);
        }
        y += rowHeight;
      });
      if (day.stay) {
        roundRect(ctx, PAD + 8, y - 8, WIDTH - PAD * 2 - 16, STAY_HEIGHT - 12, 18, COLORS.bg);
        ctx.fillStyle = COLORS.ink;
        ctx.font = `700 26px ${FONT}`;
        const price = day.stay.price !== null ? `  约 ¥${formatMoney(day.stay.price)}/人·晚` : '';
        ctx.fillText(clip(ctx, `🏨 今晚住：${day.stay.area}${price}${day.stay.reason ? ` · ${day.stay.reason}` : ''}`, WIDTH - PAD * 2 - 56), PAD + 28, y + 32);
        y += STAY_HEIGHT;
      }
      y += 64;
    });

    // 费用明细
    if (budget) {
      roundRect(ctx, PAD - 16, y - 20, WIDTH - (PAD - 16) * 2, 124, 28, COLORS.card);
      ctx.fillStyle = COLORS.ink;
      ctx.font = `800 30px ${FONT}`;
      ctx.fillText(`人均约 ¥${formatMoney(budget.total)}`, PAD + 8, y + 26);
      ctx.fillStyle = COLORS.muted;
      ctx.font = `600 24px ${FONT}`;
      ctx.fillText(clip(ctx, budgetParts(budget).join(' · '), WIDTH - PAD * 2 - 16), PAD + 8, y + 70);
      y += 130;
    }

    ctx.fillStyle = COLORS.muted;
    ctx.font = `500 22px ${FONT}`;
    ctx.fillText('费用和游玩参考由 AI 估算整理，仅供参考', PAD, height - 72);
    if (options.site) ctx.fillText(options.site, PAD, height - 38);
    return canvas;
  }

  async function drawRouteMap(ctx, days, box, dayColor, startPoint = null) {
    const points = [
      ...(startPoint ? [startPoint] : []),
      ...days.flatMap(day => [...day.spots.filter(root.PlannerCore.isValidCoordinate), ...day.legs.flatMap(leg => (leg?.path || []).map(([lat, lng]) => ({ lat, lng })))])
    ];
    const zoom = fitZoom(points, box.w, box.h);
    const projected = points.map(spot => project(spot, zoom));
    const xs = projected.map(point => point.x);
    const ys = projected.map(point => point.y);
    const center = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    const origin = { x: center.x - box.w / 2, y: center.y - box.h / 2 };
    const toCanvas = spot => {
      const point = project(spot, zoom);
      return { x: box.x + point.x - origin.x, y: box.y + point.y - origin.y };
    };
    ctx.save();
    roundRect(ctx, box.x, box.y, box.w, box.h, 28, '#e9e4d8');
    ctx.clip();
    await drawTiles(ctx, box, origin, zoom);
    days.forEach(day => {
      const color = dayColor ? dayColor(day.name) : COLORS.brand;
      const valid = day.spots.filter(root.PlannerCore.isValidCoordinate);
      const stops = valid.map(toCanvas);
      // 有高德路线的路段沿真实道路画，没有的画直线
      const route = valid.flatMap((spot, index) => {
        if (!index) {
          if (day.name === '第1天' && startPoint) {
            const firstLeg = day.legs[day.spots.indexOf(spot)];
            return [startPoint, ...(firstLeg?.path || []).map(([lat, lng]) => ({ lat, lng })), spot];
          }
          return [spot];
        }
        const leg = day.legs[day.spots.indexOf(spot)];
        return [...(leg?.path || []).map(([lat, lng]) => ({ lat, lng })), spot];
      }).map(toCanvas);
      if (route.length > 1) {
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 12;
        strokePath(ctx, route);
        ctx.strokeStyle = color;
        ctx.lineWidth = 6;
        strokePath(ctx, route);
      }
      stops.forEach((point, index) => {
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(point.x, point.y, 21, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(point.x, point.y, 17, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = `800 20px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.fillText(String(index + 1), point.x, point.y + 7);
        ctx.textAlign = 'left';
      });
    });
    if (startPoint) {
      const point = toCanvas(startPoint);
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(point.x, point.y, 23, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = COLORS.accent;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 19, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = `800 20px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText('起', point.x, point.y + 7);
      ctx.textAlign = 'left';
    }
    // 图例：每天的颜色
    let x = box.x + 20;
    ctx.font = `700 22px ${FONT}`;
    days.forEach(day => {
      const w = ctx.measureText(day.name).width + 44;
      roundRect(ctx, x, box.y + box.h - 56, w, 38, 19, 'rgba(255,255,255,0.92)');
      ctx.fillStyle = dayColor ? dayColor(day.name) : COLORS.brand;
      ctx.beginPath();
      ctx.arc(x + 18, box.y + box.h - 37, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = COLORS.ink;
      ctx.fillText(day.name, x + 32, box.y + box.h - 29);
      x += w + 10;
    });
    ctx.restore();
  }

  function strokePath(ctx, points) {
    ctx.beginPath();
    points.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
    ctx.stroke();
  }

  // Web 墨卡托投影，和地图瓦片的像素坐标一致
  function project(spot, zoom) {
    const scale = TILE_SIZE * 2 ** zoom;
    const sin = Math.min(Math.max(Math.sin(spot.lat * Math.PI / 180), -0.9999), 0.9999);
    return { x: (spot.lng + 180) / 360 * scale, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale };
  }

  function fitZoom(points, width, height) {
    for (let zoom = 16; zoom > 3; zoom--) {
      const projected = points.map(spot => project(spot, zoom));
      const spanX = Math.max(...projected.map(point => point.x)) - Math.min(...projected.map(point => point.x));
      const spanY = Math.max(...projected.map(point => point.y)) - Math.min(...projected.map(point => point.y));
      if (spanX <= width - 160 && spanY <= height - 180) return zoom;
    }
    return 3;
  }

  async function drawTiles(ctx, box, origin, zoom) {
    const first = { x: Math.floor(origin.x / TILE_SIZE), y: Math.floor(origin.y / TILE_SIZE) };
    const last = { x: Math.floor((origin.x + box.w) / TILE_SIZE), y: Math.floor((origin.y + box.h) / TILE_SIZE) };
    const jobs = [];
    for (let tx = first.x; tx <= last.x; tx++) {
      for (let ty = first.y; ty <= last.y; ty++) jobs.push({ tx, ty, image: loadImage(TILE_URL(tx, ty, zoom)) });
    }
    const images = await Promise.all(jobs.map(job => job.image));
    jobs.forEach((job, index) => {
      if (images[index]) ctx.drawImage(images[index], box.x + job.tx * TILE_SIZE - origin.x, box.y + job.ty * TILE_SIZE - origin.y);
    });
  }

  function loadImage(src) {
    return new Promise(resolve => {
      const image = new Image();
      const timer = setTimeout(() => resolve(null), TILE_TIMEOUT_MS);
      image.crossOrigin = 'anonymous';
      image.onload = () => { clearTimeout(timer); resolve(image); };
      image.onerror = () => { clearTimeout(timer); resolve(null); };
      image.src = src;
    });
  }

  function legBetween(trip, from, to) {
    if (!root.PlannerCore.isValidCoordinate(from) || !root.PlannerCore.isValidCoordinate(to)) return null;
    return trip.legs?.[root.PlannerCore.legKey(from, to)] || null;
  }

  function groupDays(trip) {
    const names = Array.from({ length: trip.days }, (_, index) => `第${index + 1}天`);
    trip.spots.forEach(spot => { if (!names.includes(spot.day)) names.push(spot.day); });
    return names.map(name => {
      const spots = trip.spots.filter(spot => spot.day === name);
      const located = spots.filter(root.PlannerCore.isValidCoordinate);
      const km = located.length > 1 ? root.PlannerCore.buildRouteSummary(located).totalKm : 0;
      return { name, spots, km };
    }).filter(day => day.spots.length);
  }

  function budgetParts(budget) {
    return [
      budget.tickets ? `门票/体验 ¥${formatMoney(budget.tickets)}` : '',
      budget.hotel ? `住宿 ¥${formatMoney(budget.hotel)}（${budget.nights} 晚）` : '',
      budget.food ? `餐饮 ¥${formatMoney(budget.food)}` : '',
      budget.transport ? `市内交通 ¥${formatMoney(budget.transport)}` : ''
    ].filter(Boolean);
  }

  function spotCostText(spot) {
    if (spot.cost === null || spot.cost === undefined) return '';
    return spot.cost === 0 ? '免费' : `¥${formatMoney(spot.cost)}`;
  }

  function formatMoney(value) {
    return Number(value || 0).toLocaleString('zh-CN');
  }

  function clip(ctx, text, maxWidth) {
    const value = String(text || '');
    if (ctx.measureText(value).width <= maxWidth) return value;
    let result = '';
    for (const char of value) {
      if (ctx.measureText(result + char + '…').width > maxWidth) break;
      result += char;
    }
    return result + '…';
  }

  function roundRect(ctx, x, y, w, h, r, fill) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  // 分享弹窗：预览图 + 复制链接 / 保存图片 / 复制图片 / 系统分享
  async function open(trip, options) {
    const dialog = document.querySelector('#shareDialog');
    bind(dialog);
    // 先打开弹窗，地图瓦片加载需要一两秒；图片没好之前只能复制链接
    if (state.url) URL.revokeObjectURL(state.url);
    const token = {};
    state = { blob: null, url: '', trip, options, token };
    dialog.querySelector('#sharePreview').removeAttribute('src');
    dialog.querySelectorAll('[data-share]:not([data-share="link"])').forEach(button => { button.disabled = true; });
    setNote('正在生成分享图（含路线地图）…');
    if (!dialog.open) dialog.showModal();
    try {
      const canvas = await draw(trip, { budget: root.PlannerCore.estimateBudget(trip), dayColor: options.dayColor, weather: options.weather, site: location.host });
      const blob = await new Promise((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('分享图生成失败')), 'image/png'));
      if (state.token !== token) return;
      state = { ...state, blob, url: URL.createObjectURL(blob) };
      dialog.querySelector('#sharePreview').src = state.url;
      dialog.querySelectorAll('[data-share]').forEach(button => { button.disabled = false; });
      dialog.querySelector('[data-share="copy-image"]').hidden = !(root.ClipboardItem && navigator.clipboard?.write);
      dialog.querySelector('[data-share="native"]').hidden = !navigator.canShare?.({ files: [imageFile()] });
      setNote('');
    } catch (error) {
      if (state.token === token) setNote(`分享图生成失败：${error.message}，仍可复制链接分享。`);
    }
  }

  function imageFile() {
    return new File([state.blob], `${state.trip.dest}-行程.png`, { type: 'image/png' });
  }

  function bind(dialog) {
    if (dialog.dataset.bound) return;
    dialog.dataset.bound = 'true';
    dialog.addEventListener('click', event => {
      if (event.target === dialog || event.target.closest('[data-close]')) {
        dialog.close();
        return;
      }
      const action = event.target.closest('[data-share]')?.dataset.share;
      if (action) run(action).catch(error => setNote(error.name === 'AbortError' ? '' : `操作失败：${error.message}`));
    });
  }

  async function run(action) {
    if (action === 'link') {
      const href = await state.options.copyLink();
      setNote(`链接已复制${href && href.length < 120 ? `：${href}` : ''}，对方打开就能看到完整行程。`);
    }
    if (action === 'download') {
      const link = document.createElement('a');
      link.href = state.url;
      link.download = `${state.trip.dest}-行程.png`;
      link.click();
      setNote('图片已保存到下载目录。');
    }
    if (action === 'copy-image') {
      await navigator.clipboard.write([new root.ClipboardItem({ 'image/png': state.blob })]);
      setNote('图片已复制，可以直接粘贴到微信或聊天窗口。');
    }
    if (action === 'native') {
      await navigator.share({ files: [imageFile()], title: state.trip.title, text: state.trip.title });
    }
  }

  function setNote(text) {
    document.querySelector('#shareNote').textContent = text;
  }

  root.ShareImage = { draw, open, budgetParts };
})(window);
