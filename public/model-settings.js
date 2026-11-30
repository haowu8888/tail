(function (root) {
  'use strict';
  const STORAGE_KEY = 'xunjing_model_settings';
  const SOURCE_STORAGE_KEY = 'xunjing_source_settings';
  const DEFAULT_URL = 'https://api.deepseek.com/v1/chat/completions';
  const DEFAULT_MODEL = 'deepseek-chat';

  function read() {
    const connection = readConnection();
    const model = document.querySelector('#modelName').value.trim();
    if (!model) throw new Error('请填写或选择模型名称');
    return { ...connection, model };
  }

  function readConnection() {
    const apiUrl = document.querySelector('#modelApiUrl').value.trim();
    const apiKey = document.querySelector('#modelApiKey').value.trim();
    if (!apiUrl || !apiKey) throw new Error('请填写接口地址和 API Key');
    const url = new URL(apiUrl);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('接口地址必须使用 HTTP 或 HTTPS');
    return { apiUrl: url.href, apiKey };
  }

  function readSources() {
    const amapKey = document.querySelector('#amapKey')?.value.trim() || '';
    return amapKey ? { amapKey } : undefined;
  }

  // 已保存配置时收起面板，只在标题里显示当前模型，减少首屏占用
  function updateSummary(collapse) {
    const summary = document.querySelector('#modelSummary');
    const name = document.querySelector('#modelName').value.trim();
    const hasKey = Boolean(document.querySelector('#modelApiKey').value.trim());
    if (summary) summary.textContent = hasKey && name ? `已配置 ${name}${readSources() ? ' · 高德已接入' : ''}` : '未配置';
    const panel = document.querySelector('.model-settings');
    if (panel && collapse && hasKey) panel.open = false;
  }

  function init({ api, setStatus: reportStatus }) {
    const setStatus = createStatusReporter(reportStatus);
    const urlInput = document.querySelector('#modelApiUrl');
    const nameInput = document.querySelector('#modelName');
    urlInput.value = DEFAULT_URL;
    nameInput.value = DEFAULT_MODEL;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved) {
        urlInput.value = saved.apiUrl;
        nameInput.value = saved.model;
        document.querySelector('#modelApiKey').value = saved.apiKey ?? '';
      }
      const sources = JSON.parse(localStorage.getItem(SOURCE_STORAGE_KEY) || 'null');
      if (sources && document.querySelector('#amapKey')) document.querySelector('#amapKey').value = sources.amapKey ?? '';
    } catch (error) { setStatus('模型配置读取失败', error.message, true); }
    api.configure(read, readSources);
    updateSummary(true);
    bindModelList({ api, setStatus });
    document.querySelector('#saveModelSettings').addEventListener('click', () => {
      try {
        const settings = read();
        localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
        localStorage.setItem(SOURCE_STORAGE_KEY, JSON.stringify(readSources() || {}));
        setStatus('配置已保存', '接口、模型、API Key 和高德 Key 已保存到当前浏览器，后续打开会自动载入。');
        updateSummary(false);
      } catch (error) { setStatus('配置保存失败', error.message, true); }
    });
    document.querySelector('#testModelSettings').addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      setStatus('正在测试模型连接', '正在请求当前配置的模型。');
      try {
        await api.test();
        setStatus('模型连接成功', '当前接口、模型和 API Key 可用。');
      } catch (error) { setStatus('模型连接失败', error.message, true); }
      finally { button.disabled = false; }
    });
  }

  function createStatusReporter(reportStatus) {
    return (title, message, isError = false) => {
      const status = document.querySelector('#modelSettingsStatus');
      status.textContent = `${title}：${message}`;
      status.classList.toggle('error', isError);
      reportStatus(title, message, isError);
    };
  }

  function bindModelList(options) {
    const select = document.querySelector('#modelList');
    select.addEventListener('change', () => {
      if (select.value) document.querySelector('#modelName').value = select.value;
    });
    const clear = () => document.querySelector('#modelListField').classList.add('hidden');
    document.querySelector('#modelApiUrl').addEventListener('input', clear);
    document.querySelector('#modelApiKey').addEventListener('input', clear);
    document.querySelector('#fetchModelList').addEventListener('click', event => fetchModels(options, event.currentTarget));
  }

  async function fetchModels({ api, setStatus }, button) {
    button.disabled = true;
    button.textContent = '获取中…';
    setStatus('正在获取模型', '正在请求当前接口的模型列表。');
    try {
      const connection = readConnection();
      const { models } = await api.models(connection);
      const current = readConnection();
      if (current.apiUrl !== connection.apiUrl || current.apiKey !== connection.apiKey) {
        throw new Error('接口或 API Key 已修改，请重新获取模型');
      }
      const select = document.querySelector('#modelList');
      const placeholder = new Option('选择模型', '');
      select.replaceChildren(placeholder, ...models.map(id => new Option(id, id)));
      const name = document.querySelector('#modelName').value.trim();
      select.value = models.includes(name) ? name : '';
      document.querySelector('#modelListField').classList.remove('hidden');
      setStatus('模型列表已获取', `共 ${models.length} 个模型，请选择要使用的模型。`);
    } catch (error) {
      document.querySelector('#modelListField').classList.add('hidden');
      setStatus('获取模型失败', error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = '获取模型';
    }
  }

  root.ModelSettings = { init, read };
})(window);
