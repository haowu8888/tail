const CACHE_NAME = 'xunjing-v27';
const ASSETS = ['/', '/styles.css', '/source-view.css', '/responsive.css', '/account.css', '/api-client.js', '/account.js', '/loading.js', '/storage.js', '/map-view.js', '/dianping-cities.js', '/source-view.js', '/exporters.js', '/trip-model.js', '/trip-tools.js', '/share-image.js', '/idea-view.js', '/nearby-view.js', '/app.js', '/planner-core.js', '/manifest.webmanifest', '/icon.svg', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS)));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith('xunjing-') && key !== CACHE_NAME).map(key => caches.delete(key))
  )));
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  // 后台页、接口和动态 SEO 端点不走离线壳缓存，避免覆盖首页 '/'
  if (
    event.request.method !== 'GET'
    || url.pathname.startsWith('/api/')
    || url.pathname.startsWith('/admin')
    || url.pathname.startsWith('/auth/')
    || url.pathname.startsWith('/trip/')
    || url.pathname.startsWith('/guides')
    || url.pathname === '/robots.txt'
    || url.pathname === '/sitemap.xml'
    || url.pathname === '/analytics.js'
  ) return;
  const cacheKey = event.request.mode === 'navigate' ? '/' : event.request;
  event.respondWith(fetch(event.request).then(async response => {
    if (response.ok && (url.origin === self.location.origin || ASSETS.includes(url.href))) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(cacheKey, response.clone());
    }
    return response;
  }).catch(async error => {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(cacheKey);
    if (!hit) throw error;
    return hit;
  }));
});
