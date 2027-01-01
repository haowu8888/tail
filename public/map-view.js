(function (root) {
  'use strict';

  // 亮/暗模式统一使用高德瓦片（GCJ-02），暗色模式由 CSS 滤镜实现，避免切到 WGS-84 瓦片导致中国境内坐标偏移
  const LIGHT_TILES = 'https://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}';
  const DARK_TILES = LIGHT_TILES;
  let map;
  let tileLayer;
  let routeLayers = [];
  let overlayLayers = [];
  let markers = [];
  let originMarker = null;
  // 每天一种颜色；选“全部”时各天分开画，天与天之间不连线
  const DAY_COLORS = ['#0f9f6e', '#2f6fdf', '#e07a1f', '#c2417a', '#7a4fd6', '#1c9bb0', '#a8862a'];
  let pendingFit = false;
  let onFocus = () => {};

  function init(id, options = {}) {
    onFocus = options.onFocus || onFocus;
    if (typeof L === 'undefined') return;
    map = L.map(id, { zoomControl: false }).setView([35.86166, 104.195397], 4);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    tileLayer = L.tileLayer(currentTiles(), { maxZoom: 19 }).addTo(map);
  }

  // legs：高德算好的路段（键为“甲→乙”），有就按真实道路画，没有就画直线；步行用虚线
  function draw(spots, day = 'all', legs = {}, origin = null) {
    if (!map || typeof L === 'undefined') return;
    clear();
    const groups = new Map();
    spots.forEach((spot, index) => {
      if (!PlannerCore.isValidCoordinate(spot)) return;
      if (!groups.has(spot.day)) groups.set(spot.day, []);
      groups.get(spot.day).push({ spot, index });
    });
    const startPoint = PlannerCore.normalizeOrigin(origin);
    const showOrigin = startPoint && PlannerCore.isValidCoordinate(startPoint) && (day === 'all' || day === '第1天');
    if (showOrigin) {
      addOriginOverlay(startPoint, groups.get('第1天')?.[0]?.spot || null, legs);
    }
    [...groups].forEach(([groupDay, entries]) => {
      if (day !== 'all' && groupDay !== day) return;
      const color = dayColor(groupDay);
      entries.slice(1).forEach(({ spot }, order) => {
        const from = entries[order].spot;
        const leg = legs?.[PlannerCore.legKey(from, spot)];
        const path = leg?.path?.length > 1 ? [[from.lat, from.lng], ...leg.path, [spot.lat, spot.lng]] : [[from.lat, from.lng], [spot.lat, spot.lng]];
        const style = { color, weight: 4, opacity: 0.86, ...(leg ? {} : { opacity: 0.55 }), ...(leg?.mode === 'walk' || !leg ? { dashArray: '6 8' } : {}) };
        routeLayers.push(L.polyline(path, style).addTo(map));
      });
      if (entries.length === 1) routeLayers.push(L.polyline([[entries[0].spot.lat, entries[0].spot.lng]], { color }).addTo(map));
      entries.forEach(({ spot, index }, order) => addMarker(spot, index, order + 1, color));
    });
    if (!routeLayers.length) return;
    pendingFit = map.getContainer().offsetWidth === 0;
    if (!pendingFit) fitRoute();
    setTimeout(() => map.invalidateSize(), 120);
  }

  function addOriginOverlay(origin, firstSpot, legs) {
    const color = dayColor('第1天');
    if (origin.radiusKm) {
      const ring = L.circle([origin.lat, origin.lng], {
        radius: origin.radiusKm * 1000,
        color,
        weight: 1.5,
        opacity: 0.45,
        dashArray: '6 6',
        fillColor: color,
        fillOpacity: 0.05,
        interactive: false
      }).addTo(map);
      overlayLayers.push(ring);
    }
    if (firstSpot) {
      const leg = legs?.[PlannerCore.originLegKey(firstSpot)];
      const path = leg?.path?.length > 1
        ? [[origin.lat, origin.lng], ...leg.path, [firstSpot.lat, firstSpot.lng]]
        : [[origin.lat, origin.lng], [firstSpot.lat, firstSpot.lng]];
      const style = { color, weight: 4, opacity: leg ? 0.86 : 0.55, dashArray: '6 8' };
      routeLayers.push(L.polyline(path, style).addTo(map));
    } else {
      routeLayers.push(L.polyline([[origin.lat, origin.lng]], { color }).addTo(map));
    }
    const icon = L.divIcon({
      html: '<div class="origin-marker">起</div>',
      className: '',
      iconSize: [34, 34],
      iconAnchor: [17, 17]
    });
    const detail = [origin.name, origin.radiusKm ? `周边 ${origin.radiusKm} km` : ''].filter(Boolean).join(' · ');
    originMarker = L.marker([origin.lat, origin.lng], { icon, zIndexOffset: 200 })
      .bindPopup(`<b>当前位置（出发点）</b><br>${escapeHTML(detail)}`)
      .addTo(map);
  }

  function dayColor(day) {
    const number = Number(String(day || '').match(/\d+/)?.[0] || 1);
    return DAY_COLORS[(number - 1) % DAY_COLORS.length];
  }

  function fitRoute() {
    const bounds = routeLayers.reduce((all, layer) => all.extend(layer.getBounds()), L.latLngBounds([]));
    map.fitBounds(bounds, { padding: [42, 42], maxZoom: 15 });
  }

  // 容器从隐藏切到可见后重新计算尺寸；隐藏时绘制的路线在这里补一次聚焦
  function refresh() {
    if (!map) return;
    map.invalidateSize();
    if (pendingFit && routeLayers.length) fitRoute();
    pendingFit = false;
  }

  function addMarker(spot, index, order, color) {
    const icon = L.divIcon({
      html: `<div class="route-marker" style="background:${color}">${order}</div>`,
      className: '',
      iconSize: [30, 30],
      iconAnchor: [15, 15]
    });
    const marker = L.marker([spot.lat, spot.lng], { icon })
      .bindPopup(`<b>${escapeHTML(spot.name)}</b><br>${escapeHTML(spot.day || '')} ${escapeHTML(spot.period || '')}`)
      .addTo(map);
    marker.on('click', () => onFocus(index));
    markers[index] = marker;
  }

  function focus(index) {
    const marker = markers[index];
    if (!map || !marker) return;
    map.flyTo(marker.getLatLng(), 15, { animate: true, duration: 0.7 });
    marker.openPopup();
  }

  function focusOrigin() {
    if (!map || !originMarker) return;
    map.flyTo(originMarker.getLatLng(), 15, { animate: true, duration: 0.7 });
    originMarker.openPopup();
  }

  function refreshTheme() {
    if (tileLayer && tileLayer._url !== currentTiles()) tileLayer.setUrl(currentTiles());
  }

  function currentTiles() {
    return document.documentElement.classList.contains('dark') ? DARK_TILES : LIGHT_TILES;
  }

  function clear() {
    markers.forEach(marker => map.removeLayer(marker));
    markers = [];
    if (originMarker) {
      map.removeLayer(originMarker);
      originMarker = null;
    }
    routeLayers.forEach(layer => map.removeLayer(layer));
    routeLayers = [];
    overlayLayers.forEach(layer => map.removeLayer(layer));
    overlayLayers = [];
  }

  function escapeHTML(value) {
    return String(value || '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }

  root.MapView = { init, draw, focus, focusOrigin, refresh, refreshTheme, dayColor };
})(window);
