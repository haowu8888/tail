(function (root) {
  'use strict';

  function toMarkdown(trip) {
    const rows = trip.spots.map((spot, index) => `${index + 1}. **${spot.day} ${spot.period} ${spot.time || ''}** - ${spot.name}`);
    return [`## ${trip.title}`, '', `目的地：${trip.dest}`, '', ...rows].join('\n');
  }

  function toJSON(trip) {
    return JSON.stringify(trip, null, 2);
  }

  const ICS_LINE_BYTES = 75;
  const DEFAULT_TIMES = Object.freeze({ '上午': '09:00', '下午': '14:00', '晚上': '19:00' });

  function toICS(trip, options = {}) {
    const start = parseStartDate(options.startDate);
    const stamp = formatDate(new Date());
    const events = trip.spots.flatMap((spot, index) => [
      'BEGIN:VEVENT',
      'UID:' + escapeICS(trip.id || 'trip') + '-' + index + '@xunjing',
      'DTSTAMP:' + stamp,
      'DTSTART:' + eventDate(spot, start),
      'SUMMARY:' + escapeICS(trip.dest + ' ' + spot.day + ' ' + spot.period + ' ' + spot.name),
      'DESCRIPTION:' + escapeICS(spot.desc || ''),
      'END:VEVENT'
    ]);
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

  function eventDate(spot, start) {
    const day = String(spot.day).match(/^第([1-9]\d*)天$/);
    const time = spot.time === '自定义' ? DEFAULT_TIMES[spot.period] : spot.time || DEFAULT_TIMES[spot.period];
    if (!day || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time || '')) throw new Error('景点日期或时间无效');
    const date = new Date(start.getTime());
    date.setUTCDate(date.getUTCDate() + Number(day[1]) - 1);
    // 浮动时间由日历按使用者当地时区解释，不将目的地时间误转为服务器时区。
    return date.toISOString().slice(0, 10).replace(/-/g, '') + 'T' + time.replace(':', '') + '00';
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
