(function (root) {
  'use strict';

  const $ = selector => document.querySelector(selector);
  const GEO_OPTIONS = { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 };
  const state = { geo: null, geoInputText: '', locating: false, busy: false };
  let api;
  let onPlan = () => {};

  // 首页“附近微旅行”：浏览器定位 + 高德逆地理编码，失败时提示手动输入位置
  function init(options) {
    api = options.api;
    onPlan = options.onPlan;
    $('#locateBtn')?.addEventListener('click', locate);
    $('#nearbyLocationInput')?.addEventListener('input', handleManualEdit);
    $('#nearbyForm')?.addEventListener('submit', event => {
      event.preventDefault();
      submit();
    });
  }

  function handleManualEdit(event) {
    const value = event.target.value.trim();
    if (state.geo && value !== state.geoInputText) {
      state.geo = null;
      state.geoInputText = '';
    }
    if (value && $('#nearbyHint')?.classList.contains('error')) clearHint();
  }

  function setVisible(visible) {
    $('#nearbyForm')?.classList.toggle('hidden', !visible);
    $('#nearbyHint')?.classList.toggle('hidden', !visible || !$('#nearbyHint')?.textContent);
    if (visible) $('#nearbyLocationInput')?.focus();
  }

  function setBusy(isBusy) {
    state.busy = isBusy;
    syncControls();
    $('#nearbyForm')?.setAttribute('aria-busy', String(isBusy));
  }

  function syncControls() {
    const disabled = state.busy || state.locating;
    document.querySelectorAll('#nearbyForm button').forEach(button => { button.disabled = disabled; });
  }

  async function locate() {
    if (state.locating || state.busy) return;
    if (!navigator.geolocation) {
      showHint('当前浏览器不支持自动定位，请在上方手动输入当前位置（如“西湖区文三路”或商圈名）。', true);
      $('#nearbyLocationInput')?.focus();
      return;
    }
    state.locating = true;
    syncControls();
    const stopLoading = root.Loading ? root.Loading.start($('#locateBtn'), '定位中…') : () => {};
    showHint('正在获取浏览器定位，请允许位置权限…');
    try {
      const position = await getCurrentPosition();
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      state.geo = { lat, lng, coordType: 'wgs84' };
      state.geoInputText = $('#nearbyLocationInput').value.trim();
      await resolveAddress(lat, lng);
    } catch (error) {
      showHint(describeGeoError(error), true);
      $('#nearbyLocationInput')?.focus();
    } finally {
      stopLoading();
      state.locating = false;
      syncControls();
    }
  }

  async function resolveAddress(lat, lng) {
    const coordText = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    if (!api.hasAmapKey()) {
      showHint(`已获取当前坐标（${coordText}），管理员未配置高德 Key，可手动补充所在城市名，或直接点击规划。`);
      return;
    }
    if (!root.Account?.user) {
      showHint(`已获取当前坐标（${coordText}），登录后点「规划附近路线」会自动识别当前街道，也可以先手动输入位置。`);
      return;
    }
    showHint('已获取定位，正在通过高德识别当前位置…');
    try {
      const { location } = await api.reverseGeocode({ lat, lng, coordType: 'wgs84' });
      state.geo = { ...location, coordType: 'gcj02' };
      const label = location.name || location.address || location.city || '';
      if (label) {
        $('#nearbyLocationInput').value = label;
        state.geoInputText = label;
      }
      showHint(`已定位：${location.address || label}（可直接规划，也可手动修改位置）`);
    } catch (error) {
      showHint(`已获取定位坐标（${coordText}），但高德地址解析失败（${error.message}），请手动输入所在城市或地标。`, true);
      $('#nearbyLocationInput')?.focus();
    }
  }

  function submit() {
    if (state.busy || state.locating) return;
    const text = $('#nearbyLocationInput').value.trim();
    const radiusKm = Number($('#nearbyRadiusInput').value) || 15;
    const days = Number($('#nearbyDaysInput').value) || 1;
    if (!text && !state.geo) {
      showHint('请先点击「自动定位」，或手动输入你当前所在的位置。', true);
      $('#nearbyLocationInput')?.focus();
      return;
    }
    clearHint();
    const origin = state.geo
      ? { ...state.geo, name: text || state.geo.name || '当前位置', radiusKm }
      : { name: text, radiusKm };
    onPlan({
      dest: state.geo?.city || text || '当前位置',
      days,
      origin
    });
  }

  function getCurrentPosition() {
    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, GEO_OPTIONS);
    });
  }

  function describeGeoError(error) {
    const code = Number(error?.code);
    if (code === 1) return '定位权限被拒绝，请在浏览器中允许定位，或直接在上方手动输入当前位置。';
    if (code === 2) return '暂时获取不到定位信号，请手动输入你当前所在的街道、商圈或城市。';
    if (code === 3) return '定位超时，请重试，或直接在上方手动输入当前位置。';
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      return '当前页面不是 HTTPS 环境，浏览器限制自动定位，请手动输入你当前的位置。';
    }
    return `定位失败：${error?.message || '请手动输入当前位置。'}`;
  }

  function showHint(message, isError = false) {
    const node = $('#nearbyHint');
    if (!node) return;
    node.textContent = message;
    node.classList.toggle('error', isError);
    node.classList.toggle('hidden', !message);
  }

  function clearHint() {
    showHint('', false);
  }

  root.NearbyView = { init, setVisible, setBusy, locate, describeGeoError };
})(window);
