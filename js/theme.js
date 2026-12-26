(function() {
  'use strict';

  function getSavedTheme() {
    try { return localStorage.getItem('rymspace_theme') || 'dark'; }
    catch (_) { return 'dark'; }
  }

  function applyTheme(theme) {
    const eff = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', eff);

    document.querySelectorAll('.theme-toggle-btn').forEach(btn => {
      btn.textContent = eff === 'dark' ? '☀️' : '🌙';
      btn.title = eff === 'dark'
        ? 'Switch to Antique Parchment (Light Mode)'
        : 'Switch to Warm Studio Amber (Dark Mode)';
      btn.setAttribute('aria-label', btn.title);
    });

    if (typeof window.onThemeChanged === 'function') {
      try { window.onThemeChanged(eff); } catch (_) {}
    }
  }

  window.RymTheme = {
    get: getSavedTheme,
    set(theme) {
      try { localStorage.setItem('rymspace_theme', theme); } catch (_) {}
      applyTheme(theme);
    },
    toggle() {
      const next = getSavedTheme() === 'dark' ? 'light' : 'dark';
      this.set(next);
      return next;
    },
  };

  applyTheme(getSavedTheme());

  document.addEventListener('DOMContentLoaded', () => {
    applyTheme(getSavedTheme());
    document.querySelectorAll('.theme-toggle-btn').forEach(btn => {
      btn.addEventListener('click', e => {
        e.preventDefault();
        window.RymTheme.toggle();
      });
    });
  });
})();
