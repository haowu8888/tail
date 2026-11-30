import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('./exporters.js', import.meta.url), 'utf8');
const context = { window: {}, TextEncoder };
vm.runInNewContext(source, context);
const exporters = context.window.TravelExport;
const trip = {
  title: '重庆 1日完整行程',
  dest: '重庆',
  spots: [
    { day: '第1天', period: '上午', time: '09:00', name: '解放碑' },
    { day: '第1天', period: '下午', time: '14:00', name: '磁器口' }
  ]
};

assert.match(exporters.toMarkdown(trip), /## 重庆 1日完整行程/);
assert.match(exporters.toICS(trip, { startDate: '2026-12-01' }), /BEGIN:VCALENDAR/);
assert.match(exporters.toICS(trip, { startDate: '2026-12-01' }), /SUMMARY:重庆 第1天 上午 解放碑/);
assert.equal(JSON.parse(exporters.toJSON(trip)).dest, '重庆');

console.log('exporter tests passed');
