'use strict';

const PlannerCore = require('../../planner-core.js');

const CITY_GUIDES = [
    { city: '重庆', days: 3, theme: '美食夜景', subtitle: '山城立体交通、洪崖洞夜景与地道火锅 3 日动线', spots: ['解放碑', '山城步道', '李子坝轻轨站', '磁器口', '洪崖洞', '南山一棵树'] },
    { city: '成都', days: 3, theme: '美食夜景', subtitle: '大熊猫基地、宽窄巷子、太古里与老茶馆慢生活', spots: ['成都大熊猫繁育研究基地', '宽窄巷子', '人民公园鹤鸣茶社', '春熙路太古里', '锦里古街'] },
    { city: '北京', days: 4, theme: '博物馆人文', subtitle: '故宫中轴线、天坛颐和园、胡同漫步与长城经典路线', spots: ['天安门广场', '故宫博物院', '景山公园', '什刹海', '颐和园', '天坛公园'] },
    { city: '上海', days: 2, theme: '经典地标+在地体验', subtitle: '外滩万国建筑群、武康路法租界街区与陆家嘴天际线', spots: ['武康大楼', '静安寺', '南京东路', '外滩', '陆家嘴', '豫园'] },
    { city: '杭州', days: 2, theme: '自然风光', subtitle: '西湖十景骑行、灵隐寺禅意与西溪湿地慢游', spots: ['断桥残雪', '孤山', '苏堤', '雷峰塔', '灵隐寺', '河坊街'] },
    { city: '西安', days: 3, theme: '博物馆人文', subtitle: '兵马俑、大唐不夜城、城墙骑行与回民街美食', spots: ['陕西历史博物馆', '大雁塔', '大唐不夜城', '西安城墙', '钟鼓楼', '回民街'] },
    { city: '厦门', days: 3, theme: '自然风光', subtitle: '鼓浪屿老别墅、环岛路海岸线与沙坡尾文艺街区', spots: ['鼓浪屿', '厦门大学', '南普陀寺', '沙坡尾', '曾厝垵', '环岛路'] },
    { city: '大理', days: 3, theme: '自然风光', subtitle: '洱海生态廊道骑行、喜洲古镇稻田与苍山日落', spots: ['大理古城', '崇圣寺三塔', '龙龛码头', '喜洲古镇', '双廊古镇', '理想邦'] },
    { city: '青岛', days: 2, theme: '经典地标+在地体验', subtitle: '八大关红瓦绿树、栈桥海风与啤酒博物馆体验', spots: ['栈桥', '信号山公园', '八大关', '五四广场', '青岛啤酒博物馆', '小麦岛'] },
    { city: '长沙', days: 2, theme: '美食夜景', subtitle: '岳麓山橘子洲、湖南省博与五一广场夜宵江湖', spots: ['橘子洲头', '岳麓山', '湖南博物院', '太平老街', '超级文和友', '五一广场'] }
];

function createSeoRoutes({ config, shares }) {
    return async function handleSeo({ request, pathname }) {
        if (request.method !== 'GET' && request.method !== 'HEAD') return null;

        if (pathname === '/robots.txt') {
            const origin = resolveOrigin(request, config);
            const body = [
                'User-agent: *',
                'Allow: /',
                'Allow: /guides',
                'Allow: /guides/',
                'Allow: /trip/',
                'Disallow: /admin',
                'Disallow: /api/',
                'Disallow: /auth/',
                '',
                `Sitemap: ${origin}/sitemap.xml`,
                ''
            ].join('\n');
            return textResponse(body, 'text/plain; charset=utf-8');
        }

        if (pathname === '/sitemap.xml') {
            const origin = resolveOrigin(request, config);
            const savedShares = await shares.list(500);
            const now = new Date().toISOString();
            const urls = [
                { loc: `${origin}/`, lastmod: now, changefreq: 'daily', priority: '1.0' },
                { loc: `${origin}/guides`, lastmod: now, changefreq: 'weekly', priority: '0.9' },
                ...CITY_GUIDES.map(item => ({
                    loc: `${origin}/guides/${encodeURIComponent(item.city)}`,
                    lastmod: now,
                    changefreq: 'weekly',
                    priority: '0.85'
                })),
                ...savedShares.map(item => ({
                    loc: `${origin}/trip/${item.id}`,
                    lastmod: item.updatedAt,
                    changefreq: 'monthly',
                    priority: '0.75'
                }))
            ];
            const xml = [
                '<?xml version="1.0" encoding="UTF-8"?>',
                '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
                ...urls.map(u =>
                    `  <url><loc>${escapeXml(u.loc)}</loc><lastmod>${escapeXml(u.lastmod)}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`
                ),
                '</urlset>'
            ].join('\n');
            return textResponse(xml, 'application/xml; charset=utf-8');
        }

        if (pathname === '/analytics.js') {
            return textResponse(buildAnalyticsScript(config), 'text/javascript; charset=utf-8', 'no-cache');
        }

        if (pathname === '/guides') {
            const origin = resolveOrigin(request, config);
            const savedShares = await shares.list(24);
            return htmlResponse(renderGuidesIndex({ origin, savedShares }));
        }

        const guideMatch = pathname.match(/^\/guides\/([^/]+)$/);
        if (guideMatch) {
            const city = safeDecode(guideMatch[1]).trim();
            const origin = resolveOrigin(request, config);
            const guide = CITY_GUIDES.find(item => item.city === city);
            const savedShares = (await shares.list(200)).filter(item => item.dest === city || item.dest.includes(city));
            if (!guide && savedShares.length === 0) {
                return htmlResponse(renderNotFoundPage({ origin, title: `暂无「${city}」专题攻略`, ctaHref: `/?dest=${encodeURIComponent(city)}`, ctaText: `立即用 AI 生成 ${city} 行程` }), 404);
            }
            return htmlResponse(renderCityGuide({ origin, city, guide, savedShares }));
        }

        const tripMatch = pathname.match(/^\/trip\/([^/]+)$/);
        if (tripMatch) {
            const id = tripMatch[1];
            const origin = resolveOrigin(request, config);
            let trip;
            try {
                trip = await shares.load(id);
            } catch {
                return htmlResponse(renderNotFoundPage({ origin, title: '分享的行程不存在或已过期', ctaHref: '/', ctaText: '返回首页生成新行程' }), 404);
            }
            return htmlResponse(renderSharedTripPage({ origin, id, trip }));
        }

        return null;
    };
}

function resolveOrigin(request, config) {
    const url = new URL(request.url);
    const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const host = request.headers.get('host');
    if (host && host !== 'local.test') {
        const proto = forwardedProto || (url.protocol === 'https:' ? 'https' : '') || (config.publicUrl?.startsWith('https://') ? 'https' : 'http');
        return `${proto}://${host}`;
    }
    if (config.publicUrl) return config.publicUrl;
    return `${forwardedProto || url.protocol.replace(':', '') || 'https'}://${url.host}`;
}

function buildAnalyticsScript(config) {
    const lines = [
        '(function(){',
        '  function track(eventName, pathValue){',
        '    try {',
        '      var payload = JSON.stringify({ event: String(eventName || "pageview"), path: String(pathValue || location.pathname) });',
        '      if (navigator.sendBeacon) {',
        '        navigator.sendBeacon("/api/analytics/event", new Blob([payload], { type: "application/json" }));',
        '      }',
        '    } catch (_) {}',
        '  }',
        '  window.XunjingTrack = track;',
        '  if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", function(){ track("pageview", location.pathname); }); }',
        '  else { track("pageview", location.pathname); }'
    ];
    if (config.analyticsScriptUrl && config.analyticsWebsiteId) {
        lines.push(
            `  var u=document.createElement("script");u.defer=true;u.src=${JSON.stringify(config.analyticsScriptUrl)};u.setAttribute("data-website-id",${JSON.stringify(config.analyticsWebsiteId)});document.head.appendChild(u);`
        );
    }
    if (config.baiduTongjiId) {
        lines.push(
            `  window._hmt=window._hmt||[];var b=document.createElement("script");b.async=true;b.src="https://hm.baidu.com/hm.js?${encodeURIComponent(config.baiduTongjiId)}";document.head.appendChild(b);`
        );
    }
    lines.push('})();');
    return lines.join('\n');
}

function renderGuidesIndex({ origin, savedShares }) {
    const title = '热门城市旅行攻略与 AI 路线广场 | 寻境';
    const description = '精选重庆、成都、北京、上海、杭州、西安、厦门、大理等热门城市多日旅游攻略，一键生成高德真实道路与地铁换乘行程。';
    const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: title,
        description,
        url: `${origin}/guides`
    };
    const cityCards = CITY_GUIDES.map(item => `
      <article class="card">
        <div class="badge">${item.days} 天 · ${escapeHtml(item.theme)}</div>
        <h2><a href="/guides/${encodeURIComponent(item.city)}">${escapeHtml(item.city)} ${item.days} 日游攻略</a></h2>
        <p>${escapeHtml(item.subtitle)}</p>
        <p class="spots">必去站点：${escapeHtml(item.spots.join(' · '))}</p>
        <div class="actions">
          <a class="btn primary" href="/?dest=${encodeURIComponent(item.city)}&days=${item.days}">一键生成同款</a>
          <a class="btn ghost" href="/guides/${encodeURIComponent(item.city)}">查看专题</a>
        </div>
      </article>`).join('');

    const sharedSection = savedShares.length ? `
      <section class="section">
        <h2>最新公开分享行程</h2>
        <div class="grid">
          ${savedShares.map(item => `
            <article class="card">
              <div class="badge">${escapeHtml(item.dest)} · ${item.days} 天 · ${item.spotCount} 站</div>
              <h3><a href="/trip/${item.id}">${escapeHtml(item.title)}</a></h3>
              <div class="actions">
                <a class="btn primary" href="/trip/${item.id}">查看详情</a>
                <a class="btn ghost" href="/?s=${item.id}">在地图打开</a>
              </div>
            </article>`).join('')}
        </div>
      </section>` : '';

    return layoutHtml({
        title,
        description,
        canonical: `${origin}/guides`,
        jsonLd,
        body: `
      <header class="hero">
        <a class="back" href="/">← 返回寻境首页</a>
        <h1>热门城市旅游攻略与真实路线库</h1>
        <p>${escapeHtml(description)}</p>
      </header>
      <section class="section">
        <h2>热门目的地专题</h2>
        <div class="grid">${cityCards}</div>
      </section>
      ${sharedSection}`
    });
}

function renderCityGuide({ origin, city, guide, savedShares }) {
    const days = guide ? guide.days : (savedShares[0]?.days || 3);
    const title = `${city}${days}日游旅游攻略与真实交通路线 | 寻境`;
    const description = guide
        ? `${city}${days}天自由行路线参考：包含${guide.spots.join('、')}等热门景点，支持按真实道路计算步行、公交与打车花费。`
        : `${city}公开旅行路线与景点攻略合集，支持在地图查看或一键定制同款行程。`;
    const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'TouristDestination',
        name: city,
        description,
        url: `${origin}/guides/${encodeURIComponent(city)}`
    };
    return layoutHtml({
        title,
        description,
        canonical: `${origin}/guides/${encodeURIComponent(city)}`,
        jsonLd,
        body: `
      <header class="hero">
        <a class="back" href="/guides">← 全部城市攻略</a>
        <h1>${escapeHtml(city)} ${days} 日游路线攻略</h1>
        <p>${escapeHtml(description)}</p>
        <div class="actions">
          <a class="btn primary" href="/?dest=${encodeURIComponent(city)}&days=${days}">立即生成我的 ${escapeHtml(city)} 行程</a>
          <a class="btn ghost" href="/">推荐其他目的地</a>
        </div>
      </header>
      ${guide ? `
      <section class="section">
        <h2>经典打卡地标推荐</h2>
        <div class="chips">${guide.spots.map(s => `<span class="chip">${escapeHtml(s)}</span>`).join('')}</div>
      </section>` : ''}
      <section class="section">
        <h2>社区分享的 ${escapeHtml(city)} 行程</h2>
        ${savedShares.length ? `<div class="grid">${savedShares.map(item => `
          <article class="card">
            <div class="badge">${item.days} 天 · ${item.spotCount} 站</div>
            <h3><a href="/trip/${item.id}">${escapeHtml(item.title)}</a></h3>
            <div class="actions">
              <a class="btn primary" href="/trip/${item.id}">阅读完整行程</a>
              <a class="btn ghost" href="/?s=${item.id}">地图交互版</a>
            </div>
          </article>`).join('')}</div>` : `<p class="muted">暂无公开分享的 ${escapeHtml(city)} 行程，点击上方按钮即可免费生成第一份！</p>`}
      </section>`
    });
}

function renderSharedTripPage({ origin, id, trip }) {
    const dest = String(trip.dest || '旅行目的地');
    const daysCount = Number(trip.days || 1);
    const title = `${trip.title || `${dest} ${daysCount}日游`} | 寻境旅行手账`;
    const spotNames = (trip.spots || []).slice(0, 6).map(s => s.name).filter(Boolean);
    const description = `${dest}${daysCount}天行程攻略（共${(trip.spots || []).length}站）：${spotNames.join(' → ')}，含高德路线与费用估算。`;
    const budget = PlannerCore.estimateBudget(trip);
    const stays = PlannerCore.normalizeStays(trip.stays);
    const grouped = groupTripDays(trip.spots || []);

    const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'TouristTrip',
        name: trip.title || `${dest} ${daysCount} 日游`,
        description,
        url: `${origin}/trip/${id}`,
        itinerary: {
            '@type': 'ItemList',
            itemListElement: (trip.spots || []).map((spot, idx) => ({
                '@type': 'ListItem',
                position: idx + 1,
                name: spot.name,
                description: spot.desc || ''
            }))
        }
    };

    const daysHtml = grouped.map(day => {
        const stay = stays.find(s => s.day === day.name);
        return `
        <section class="day-card">
          <h2>${escapeHtml(day.name)} · ${day.spots.length} 站</h2>
          <ol class="spot-list">
            ${day.spots.map(spot => `
              <li>
                <div class="spot-meta">${escapeHtml(spot.period || '')} ${spot.time && spot.time !== '自定义' ? escapeHtml(spot.time) : ''} ${spot.tag ? `· ${escapeHtml(spot.tag)}` : ''}</div>
                <strong>${escapeHtml(spot.name)}</strong>
                ${spot.desc ? `<p>${escapeHtml(spot.desc)}</p>` : ''}
                ${spot.tips?.summary ? `<p class="tip">游玩参考：${escapeHtml(spot.tips.summary)}</p>` : ''}
              </li>`).join('')}
          </ol>
          ${stay ? `<p class="stay">🏨 住宿建议：${escapeHtml(stay.area)}${stay.price !== null ? `（约 ¥${stay.price}/晚）` : ''}${stay.reason ? ` · ${escapeHtml(stay.reason)}` : ''}</p>` : ''}
        </section>`;
    }).join('');

    return layoutHtml({
        title,
        description,
        canonical: `${origin}/trip/${id}`,
        jsonLd,
        body: `
      <header class="hero">
        <a class="back" href="/guides">← 热门城市攻略</a>
        <div class="badge">${escapeHtml(dest)} · ${daysCount} 天 · ${(trip.spots || []).length} 站${budget ? ` · 人均约 ¥${Math.round(budget.total)}` : ''}</div>
        <h1>${escapeHtml(trip.title || `${dest} ${daysCount} 日游`)}</h1>
        <p>${escapeHtml(description)}</p>
        <div class="actions">
          <a class="btn primary" href="/?s=${encodeURIComponent(id)}">在交互地图中打开 / 保存长图</a>
          <a class="btn ghost" href="/?dest=${encodeURIComponent(dest)}&days=${daysCount}">生成我的 ${escapeHtml(dest)} 专属行程</a>
        </div>
      </header>
      <div class="days">${daysHtml}</div>`
    });
}

function renderNotFoundPage({ origin, title, ctaHref, ctaText }) {
    return layoutHtml({
        title: `${title} | 寻境`,
        description: '寻境智能旅行手账：输入城市即可生成带高德真实路线与费用估算的多日行程。',
        canonical: origin,
        noindex: true,
        body: `
      <header class="hero">
        <h1>${escapeHtml(title)}</h1>
        <p>使用寻境智能旅行手账，30 秒生成含真实交通路线、天气与预算的旅行攻略。</p>
        <div class="actions">
          <a class="btn primary" href="${escapeHtml(ctaHref)}">${escapeHtml(ctaText)}</a>
          <a class="btn ghost" href="/guides">浏览热门城市攻略</a>
        </div>
      </header>`
    });
}

function groupTripDays(spots) {
    const map = new Map();
    for (const spot of spots) {
        const key = spot.day || '第1天';
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(spot);
    }
    return [...map.entries()].map(([name, list]) => ({ name, spots: list }));
}

function layoutHtml({ title, description, canonical, jsonLd, noindex = false, body }) {
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  ${noindex ? '<meta name="robots" content="noindex, nofollow">' : '<meta name="robots" content="index, follow">'}
  <link rel="canonical" href="${escapeHtml(canonical)}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${escapeHtml(canonical)}">
  ${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
  <script src="/analytics.js" defer></script>
  <style>
    :root{color-scheme:light;--bg:#f6f3ec;--card:#fffdf9;--ink:#1b2620;--muted:#5b6660;--brand:#096245;--line:#e3dccf}
    *{box-sizing:border-box} body{margin:0;font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;background:var(--bg);color:var(--ink);line-height:1.6}
    .wrap{max-width:1040px;margin:0 auto;padding:28px 18px 64px}
    .hero{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:28px;margin-bottom:24px}
    .back{color:var(--brand);text-decoration:none;font-size:14px;font-weight:600}
    h1{margin:10px 0 10px;font-size:clamp(24px,4vw,36px);line-height:1.25}
    h2{margin:0 0 14px;font-size:20px}
    .badge{display:inline-block;background:#e6f2ec;color:var(--brand);font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;margin-bottom:8px}
    .actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:16px}
    .btn{display:inline-block;padding:10px 18px;border-radius:12px;text-decoration:none;font-size:14px;font-weight:600}
    .btn.primary{background:var(--brand);color:#fff} .btn.ghost{background:#ece6da;color:var(--ink)}
    .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px}
    .card,.day-card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:18px}
    .card h2,.card h3{margin:4px 0 8px;font-size:18px} .card a{color:inherit;text-decoration:none}
    .spots,.muted,.spot-meta,.tip{color:var(--muted);font-size:13px}
    .section{margin-top:26px} .days{display:grid;gap:16px}
    .spot-list{padding-left:20px;margin:0;display:grid;gap:12px}
    .stay{margin:14px 0 0;padding:10px 12px;background:#f3efe6;border-radius:10px;font-size:14px}
    .chips{display:flex;flex-wrap:wrap;gap:8px} .chip{background:var(--card);border:1px solid var(--line);padding:6px 12px;border-radius:999px;font-size:13px}
    footer{margin-top:36px;padding-top:18px;border-top:1px solid var(--line);font-size:13px;color:var(--muted);display:flex;justify-content:space-between;flex-wrap:wrap;gap:10px}
  </style>
</head>
<body>
  <main class="wrap">
    ${body}
    <footer>
      <span>寻境 · 智能旅行手账</span>
      <span><a href="/">首页规划</a> · <a href="/guides">城市攻略</a></span>
    </footer>
  </main>
</body>
</html>`;
}

function safeDecode(text) {
    try { return decodeURIComponent(text); } catch { return text; }
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function escapeXml(value) {
    return escapeHtml(value);
}

function htmlResponse(html, status = 200) {
    return new Response(html, {
        status,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }
    });
}

function textResponse(text, contentType, cacheControl = 'public, max-age=300') {
    return new Response(text, {
        status: 200,
        headers: { 'content-type': contentType, 'cache-control': cacheControl }
    });
}

module.exports = { createSeoRoutes, CITY_GUIDES };
