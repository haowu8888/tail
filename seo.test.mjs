import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { signIn } from './test-session.mjs';

const require = createRequire(import.meta.url);
const { createApp } = require('./src/server/app.cjs');

test('SEO endpoints serve robots.txt, sitemap.xml, SSR guides, SSR shared trip, and analytics', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xunjing-seo-'));
  try {
    const app = await signIn(createApp({
      config: {
        dataDir,
        publicUrl: 'https://tail.haowu.fun',
        publicDir: new URL('./public/', import.meta.url).pathname,
        analyticsScriptUrl: 'https://stats.example/script.js',
        analyticsWebsiteId: 'site-123'
      }
    }));

    const tripPayload = {
      dest: '重庆',
      days: 2,
      title: '山城夜景 <script>alert(1)</script> 2日游',
      spots: [
        { day: '第1天', period: '上午', time: '09:00', name: '解放碑', tag: '地标', desc: '城市中心广场', lat: 29.563, lng: 106.577 },
        { day: '第1天', period: '晚上', time: '19:30', name: '洪崖洞', tag: '夜景', desc: '嘉陵江夜景', lat: 29.562, lng: 106.585 }
      ]
    };

    const shareRes = await app.fetch(new Request('http://local.test/api/share', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ trip: tripPayload })
    }));
    assert.equal(shareRes.status, 200);
    const { id } = await shareRes.json();

    const robotsRes = await app.fetch(new Request('http://local.test/robots.txt'));
    assert.equal(robotsRes.status, 200);
    const robotsText = await robotsRes.text();
    assert.match(robotsText, /Sitemap: https:\/\/tail\.haowu\.fun\/sitemap\.xml/);
    assert.match(robotsText, /Disallow: \/admin/);

    const sitemapRes = await app.fetch(new Request('http://local.test/sitemap.xml'));
    assert.equal(sitemapRes.status, 200);
    const sitemapXml = await sitemapRes.text();
    assert.match(sitemapXml, /https:\/\/tail\.haowu\.fun\/guides/);
    assert.match(sitemapXml, new RegExp(`https://tail\\.haowu\\.fun/trip/${id}`));

    const headRobots = await app.fetch(new Request('http://local.test/robots.txt', { method: 'HEAD' }));
    assert.equal(headRobots.status, 200);
    assert.equal(await headRobots.text(), '');

    const headSitemap = await app.fetch(new Request('http://local.test/sitemap.xml', { method: 'HEAD' }));
    assert.equal(headSitemap.status, 200);
    assert.match(headSitemap.headers.get('content-type') || '', /application\/xml/);
    assert.equal(await headSitemap.text(), '');

    const tripRes = await app.fetch(new Request(`http://local.test/trip/${id}`));
    assert.equal(tripRes.status, 200);
    const tripHtml = await tripRes.text();
    assert.match(tripHtml, /解放碑/);
    assert.match(tripHtml, /洪崖洞/);
    assert.match(tripHtml, /application\/ld\+json/);
    assert.doesNotMatch(tripHtml, /<script>alert\(1\)<\/script>/);

    const missingTripRes = await app.fetch(new Request('http://local.test/trip/notexist12'));
    assert.equal(missingTripRes.status, 404);

    const guidesRes = await app.fetch(new Request('http://local.test/guides'));
    assert.equal(guidesRes.status, 200);
    const guidesHtml = await guidesRes.text();
    assert.match(guidesHtml, /重庆/);
    assert.match(guidesHtml, new RegExp(`/trip/${id}`));

    const cityRes = await app.fetch(new Request('http://local.test/guides/%E9%87%8D%E5%BA%86'));
    assert.equal(cityRes.status, 200);
    const cityHtml = await cityRes.text();
    assert.match(cityHtml, /重庆 3 日游路线攻略/);

    const analyticsRes = await app.fetch(new Request('http://local.test/analytics.js'));
    assert.equal(analyticsRes.status, 200);
    const analyticsJs = await analyticsRes.text();
    assert.match(analyticsJs, /https:\/\/stats\.example\/script\.js/);

    const eventRes = await app.fetch(new Request('http://local.test/api/analytics/event', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'pageview', path: '/guides' })
    }));
    assert.equal(eventRes.status, 200);
    assert.equal((await eventRes.json()).counted, true);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
