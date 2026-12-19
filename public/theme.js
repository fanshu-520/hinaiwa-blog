// Run before the first paint. The navigation page uses the same local preference.
(() => {
  const key = 'hinaiwa-theme';
  const root = document.documentElement;
  const tint = document.querySelector('meta[name="theme-color"]');
  let preference = 'auto', memoryOnly = false, timer, toggle, choice;

  function apply() {
    const now = new Date();
    const hour = now.getHours();
    const light = preference === 'auto' ? hour >= 7 && hour < 19 : preference === 'light';
    const theme = light ? 'light' : 'dark';
    if (root.dataset.theme !== theme) {
      root.dataset.theme = theme;
      tint.content = light ? '#f5f8fc' : '#0c1021';
    }
    if (toggle && choice) {
      toggle.title = light ? '切换到深色' : '切换到亮色';
      toggle.setAttribute('aria-label', toggle.title);
      choice.value = preference;
    }
    clearTimeout(timer);
    if (preference === 'auto' && !document.hidden) {
      // Follow the local clock even if the time zone changes while the tab is open.
      timer = setTimeout(apply, 60000 - now.getSeconds() * 1000 - now.getMilliseconds());
    }
  }
  function normalize(value) {
    return value === 'light' || value === 'dark' ? value : 'auto';
  }
  function restore() {
    if (!memoryOnly) {
      try { preference = normalize(localStorage.getItem(key)); }
      catch { memoryOnly = true; }
    }
    apply();
  }
  function choose(value) {
    preference = normalize(value);
    try {
      if (preference === 'auto') localStorage.removeItem(key);
      else localStorage.setItem(key, preference);
      memoryOnly = false;
    } catch { memoryOnly = true; }
    apply();
  }
  restore();
  document.addEventListener('DOMContentLoaded', () => {
    toggle = document.querySelector('#theme-toggle');
    choice = document.querySelector('#theme-choice');
    toggle.addEventListener('click', () => choose(root.dataset.theme === 'light' ? 'dark' : 'light'));
    choice.addEventListener('change', () => choose(choice.value));
    apply();
    document.querySelector('.theme-control').hidden = false;
  });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) restore();
  });
  window.addEventListener('pageshow', restore);
  document.addEventListener('visibilitychange', restore);
})();
