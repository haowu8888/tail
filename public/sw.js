const CACHE_NAME = 'xunjing-v22';
const ASSETS = ['/', '/styles.css', '/source-view.css', '/responsive.css', '/account.css', '/api-client.js', '/account.js', '/loading.js', '/storage.js', '/map-view.js', '/dianping-cities.js', '/source-view.js', '/exporters.js', '/trip-model.js', '/trip-tools.js', '/share-image.js', '/idea-view.js', '/app.js', '/planner-core.js', '/manifest.webmanifest', '/icon.svg', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'];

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
  // 后台页不走缓存，也不能把它当成首页外壳缓存下来
  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin') || url.pathname.startsWith('/auth/')) return;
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
