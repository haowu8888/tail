(function (root) {
  'use strict';

  const LEG_LABELS = { walk: '步行', transit: '公交/地铁', taxi: '打车', drive: '自驾' };

  function toMarkdown(trip) {
    const lines = [`## ${trip.title}`, '', `目的地：${trip.dest}${trip.days ? ` · ${trip.days} 天` : ''}${trip.budget ? ` · ${trip.budget}` : ''}`];
    if (trip.startDate) lines.push(`出发日期：${trip.startDate}`);
    if (trip.preferences?.hotel) lines.push(`住宿锚点：${trip.preferences.hotel}`);
    lines.push('');
    const days = [...new Set((trip.spots || []).map(spot => spot.day || '第1天'))];
    let counter = 1;
    for (const day of days) {
      lines.push(`### ${day}`, '');
      const daySpots = (trip.spots || []).filter(spot => (spot.day || '第1天') === day);
      daySpots.forEach((spot, idx) => {
        if (idx > 0 && trip.legs) {
          const prev = daySpots[idx - 1];
          const leg = trip.legs[`${prev.name}→${spot.name}`];
          if (leg) {
            const label = LEG_LABELS[leg.mode] || '前往';
            const detail = [leg.minutes ? `约 ${leg.minutes} 分钟` : '', leg.km ? `${leg.km} km` : '', leg.cost ? `¥${leg.cost}` : '', leg.summary || ''].filter(Boolean).join(' · ');
            lines.push(`> ${label}：${detail}`, '');
          }
        }
        const costText = spot.cost === 0 ? '（免费）' : (spot.cost ? `（约 ¥${spot.cost}${spot.costNote ? ` · ${spot.costNote}` : ''}）` : '');
        const checkedMark = spot.checked ? '[x] ' : '';
        lines.push(`${counter++}. ${checkedMark}**${spot.day} ${spot.period} ${spot.time || ''}** - ${spot.name}${costText}`);
        if (spot.desc) lines.push(`   - 亮点：${spot.desc}`);
        const amap = (spot.sources || []).find(s => s.id === 'amap' && s.detail);
        if (amap?.detail?.address) lines.push(`   - 地址：${amap.detail.address}${amap.detail.openTime ? ` · 开放：${amap.detail.openTime}` : ''}`);
        if (spot.tips?.tips?.length) lines.push(`   - 注意：${spot.tips.tips.join('；')}`);
        if (spot.note) lines.push(`   - 我的笔记：${spot.note}`);
        if (spot.actualCost !== undefined && spot.actualCost !== null) lines.push(`   - 实际花费：¥${spot.actualCost}`);
      });
      const stay = (trip.stays || []).find(item => item.day === day);
      if (stay?.area) {
        lines.push('', `- 🏨 今晚住：**${stay.area}**${stay.price ? `（约 ¥${stay.price}/人·晚）` : ''}${stay.reason ? ` · ${stay.reason}` : ''}`);
      }
      lines.push('');
    }
    return lines.join('\n').trim();
  }

  function toJSON(trip) {
    return JSON.stringify(trip, null, 2);
  }

  const ICS_LINE_BYTES = 75;
  const DEFAULT_TIMES = Object.freeze({ '上午': '09:00', '下午': '14:00', '晚上': '19:00' });
  const DEFAULT_DURATION_MIN = 120;

  function toICS(trip, options = {}) {
    const start = parseStartDate(options.startDate);
    const stamp = formatDate(new Date());
    const events = trip.spots.flatMap((spot, index) => {
      const range = eventRange(spot, start);
      const amap = (spot.sources || []).find(s => s.id === 'amap' && s.detail)?.detail;
      const location = amap?.address ? `${spot.name} (${amap.address})` : spot.name;
      const descParts = [
        spot.desc || '',
        amap?.openTime ? `开放时间：${amap.openTime}` : '',
        spot.tips?.tips?.length ? `注意：${spot.tips.tips.join('；')}` : '',
        spot.note ? `笔记：${spot.note}` : ''
      ].filter(Boolean);
      const lines = [
        'BEGIN:VEVENT',
        'UID:' + escapeICS(trip.id || 'trip') + '-' + index + '@xunjing',
        'DTSTAMP:' + stamp,
        'DTSTART:' + range.start,
        'DTEND:' + range.end,
        'SUMMARY:' + escapeICS(trip.dest + ' ' + spot.day + ' ' + spot.period + ' ' + spot.name),
        'LOCATION:' + escapeICS(location),
        'DESCRIPTION:' + escapeICS(descParts.join('\n'))
      ];
      if (Number.isFinite(Number(spot.lat)) && Number.isFinite(Number(spot.lng))) {
        lines.push(`GEO:${Number(spot.lat).toFixed(6)};${Number(spot.lng).toFixed(6)}`);
      }
      lines.push('END:VEVENT');
      return lines;
    });
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Xunjing//Travel Planner//CN', ...events, 'END:VCALENDAR']
      .map(foldLine).join('\r\n') + '\r\n';
  }

  function parseStartDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) throw new Error('请提供出发日期，格式为 YYYY-MM-DD');
    const date = new Date(value + 'T00:00:00Z');
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      throw new Error('出发日期无效');
    }
    return date;
  }

  function estimateDurationMinutes(spot) {
    const raw = String(spot.tips?.duration || '');
    const match = raw.match(/(\d+(?:\.\d+)?)\s*(小时|h|分钟|分)/i);
    if (!match) return DEFAULT_DURATION_MIN;
    const num = Number(match[1]);
    if (!Number.isFinite(num) || num <= 0) return DEFAULT_DURATION_MIN;
    const mins = /小时|h/i.test(match[2]) ? Math.round(num * 60) : Math.round(num);
    return Math.max(30, Math.min(360, mins));
  }

  function eventRange(spot, start) {
    const day = String(spot.day).match(/^第([1-9]\d*)天$/);
    const time = spot.time === '自定义' ? DEFAULT_TIMES[spot.period] : spot.time || DEFAULT_TIMES[spot.period];
    if (!day || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time || '')) throw new Error('景点日期或时间无效');
    const [hours, minutes] = time.split(':').map(Number);
    const begin = new Date(start.getTime());
    begin.setUTCDate(begin.getUTCDate() + Number(day[1]) - 1);
    begin.setUTCHours(hours, minutes, 0, 0);
    const end = new Date(begin.getTime() + estimateDurationMinutes(spot) * 60_000);
    return { start: formatLocalFloating(begin), end: formatLocalFloating(end) };
  }

  function formatLocalFloating(date) {
    return date.toISOString().slice(0, 10).replace(/-/g, '') + 'T'
      + String(date.getUTCHours()).padStart(2, '0')
      + String(date.getUTCMinutes()).padStart(2, '0') + '00';
  }

  function escapeICS(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n')
      .replace(/;/g, '\\;').replace(/,/g, '\\,');
  }

  function foldLine(line) {
    const encoder = new TextEncoder();
    const parts = [];
    let current = '';
    let bytes = 0;
    for (const char of line) {
      const size = encoder.encode(char).length;
      if (bytes + size > ICS_LINE_BYTES) {
        parts.push(current);
        current = ' ';
        bytes = 1;
      }
      current += char;
      bytes += size;
    }
    return parts.concat(current).join('\r\n');
  }

  function formatDate(date) {
    return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  root.TravelExport = { toMarkdown, toJSON, toICS };
})(typeof window !== 'undefined' ? window : globalThis);
