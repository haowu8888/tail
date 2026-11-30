import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

function element(tag) {
  return { tag, children: [], classes: new Set(), textContent: '',
    classList: { add(v) { this.owner.classes.add(v); }, toggle(v, on) { on ? this.owner.classes.add(v) : this.owner.classes.delete(v); } },
    dataset: {}, style: {}, setAttribute() {}, addEventListener() {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; }, querySelector: () => null };
}

function renderTrip(trip) {
  const notice = element('p');
  notice.classList.owner = notice;
  const strips = [];
  const cards = trip.spots.map(() => ({ querySelector: () => ({ before: node => strips.push(node), after: node => strips.push(node) }) }));
  const document = {
    querySelector: selector => selector === '#timeline' ? { querySelectorAll: () => [] }
      : selector === '#sourceNotice' ? notice : cards[Number(selector.match(/\d+/)[0])],
    createElement: tag => { const node = element(tag); node.classList.owner = node; return node; }
  };
  const context = { window: {}, document, URL, encodeURIComponent };
  vm.runInNewContext(readFileSync(new URL('./dianping-cities.js', import.meta.url), 'utf8'), context);
  vm.runInNewContext(readFileSync(new URL('./source-view.js', import.meta.url), 'utf8'), context);
  context.window.SourceView.render(trip);
  return { notice, pills: strips.filter(strip => String(strip.className).includes('source-strip')).map(strip => strip.children.map(pill => ({ text: pill.textContent, href: pill.href }))) };
}

const unconfigured = id => ({ id, status: 'unconfigured' });

test('unconfigured review sources become official search links and amap shows rating and cost', () => {
  const { notice, pills } = renderTrip({ dest: '重庆', spots: [
    { name: '洪崖洞', sources: [unconfigured('xiaohongshu'), unconfigured('dianping'), { id: 'amap', status: 'ok', rating: '4.6', cost: '80', href: 'https://uri.amap.com/marker?position=106.57,29.56' }] },
    { name: '解放碑', sources: [unconfigured('xiaohongshu'), unconfigured('dianping'), unconfigured('amap')] }
  ] });
  assert.deepEqual(pills[0].map(pill => pill.text), ['小红书搜一搜', '大众点评搜一搜', '高德地图 4.6 人均¥80']);
  assert.equal(pills[0][0].href, 'https://www.xiaohongshu.com/search_result?keyword=' + encodeURIComponent('重庆 洪崖洞'));
  assert.equal(pills[0][1].href, 'https://www.dianping.com/search/keyword/9/0_' + encodeURIComponent('洪崖洞'));
  assert.deepEqual(pills[1].map(pill => pill.text), ['小红书搜一搜', '大众点评搜一搜']);
  assert.match(notice.textContent, /^未接入数据源：高德地图。高德 Key 可在“模型与数据源配置”中填写/);
  assert.equal(notice.classes.has('hidden'), false);
});

test('dianping links resolve city ids from the destination, then the amap city, else fall back to bing', () => {
  const amap = city => ({ id: 'amap', status: 'ok', href: 'https://www.amap.com/place/B0FFFAB6J2', detail: { name: 'x', city, photos: [] } });
  const { notice, pills } = renderTrip({ dest: '绍兴', spots: [{ name: '鲁迅故里', sources: [unconfigured('xiaohongshu'), unconfigured('dianping')] }] });
  assert.deepEqual(pills[0].map(pill => pill.text), ['小红书搜一搜', '大众点评搜一搜']);
  assert.equal(pills[0][1].href, 'https://www.dianping.com/search/keyword/104/0_' + encodeURIComponent('鲁迅故里'));
  assert.equal(notice.textContent, '');
  const county = renderTrip({ dest: '婺源', spots: [{ name: '篁岭', sources: [unconfigured('dianping'), amap('上饶市')] }] });
  assert.equal(county.pills[0][0].href, 'https://www.dianping.com/search/keyword/1087/0_' + encodeURIComponent('篁岭'));
  const byAmap = renderTrip({ dest: '西湖', spots: [{ name: '乌镇西栅', sources: [unconfigured('dianping'), amap('杭州市')] }] });
  assert.equal(byAmap.pills[0][0].href, 'https://www.dianping.com/search/keyword/3/0_' + encodeURIComponent('乌镇西栅'));
  const district = renderTrip({ dest: '北京朝阳', spots: [{ name: '三里屯', sources: [unconfigured('dianping')] }] });
  assert.equal(district.pills[0][0].href, 'https://www.dianping.com/search/keyword/2/0_' + encodeURIComponent('三里屯'));
  const unknown = renderTrip({ dest: '火星基地', spots: [{ name: '西街', sources: [unconfigured('dianping')] }] });
  assert.equal(unknown.pills[0][0].href, 'https://cn.bing.com/search?q=' + encodeURIComponent('site:dianping.com 火星基地 西街'));
});
