(function () {
  // Anti-clickjacking (Framebusting) protection
  try {
    if (window.top !== window.self) {
      window.top.location = window.self.location;
    }
  } catch (e) {
    try {
      window.location.replace(window.location.href);
    } catch (_) {}
  }

  // Theme initialization
  try {
    var saved = localStorage.getItem('site-mode');
    var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    var mode = saved || (prefersDark ? 'dark' : 'light');
    
    var themeColors = {
      dark: '#050505',
      light: '#fdfdfd',
      sepia: '#f4ecd8',
      contrast: '#000000'
    };

    if (mode === 'light' || mode === 'sepia') {
      document.documentElement.setAttribute('data-theme', mode);
    } else if (mode === 'contrast') {
      document.documentElement.setAttribute('data-high-contrast', 'true');
    }
    
    var metaThemeColor = document.querySelector('meta[name="theme-color"]');
    if (metaThemeColor && themeColors[mode]) {
      metaThemeColor.setAttribute('content', themeColors[mode]);
    }
  } catch (e) {}

  // Reserva o espaço do bloco "Continuar lendo" antes de a Home ser hidratada (evita salto de layout)
  try {
    if (localStorage.getItem('poemas_continue_reading_dismissed_v1') !== 'true') {
      var last = JSON.parse(localStorage.getItem('poemas_reading_history_v1') || '[]')[0];
      if (last && last.slug) {
        document.documentElement.classList.add('has-reading-history');
        if (last.collectionSlug && last.nextSlug !== '') {
          document.documentElement.classList.add('has-reading-next');
        }
      }
    }
  } catch (e) {}
})();
