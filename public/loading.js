(function (root) {
  'use strict';

  // 按钮转圈 + 已等待秒数：模型生成要十几秒到一分钟，让用户知道已经点上了
  function start(button, label) {
    if (!button) return () => {};
    const original = button.textContent;
    const began = Date.now();
    button.classList.add('is-loading');
    button.setAttribute('aria-busy', 'true');
    const tick = () => {
      const seconds = Math.floor((Date.now() - began) / 1000);
      button.textContent = seconds ? `${label} ${seconds}s` : label;
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => {
      clearInterval(timer);
      button.textContent = original;
      button.classList.remove('is-loading');
      button.removeAttribute('aria-busy');
    };
  }

  root.Loading = { start };
})(window);
