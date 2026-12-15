function initTheme() {
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const buttons = document.querySelectorAll('.site-theme');
  const storageKey = 'powdercrawl-theme';

  function update() {
    const theme = root.dataset.theme ?? (system.matches ? 'dark' : 'light');
    for (const button of buttons) {
      button.toggleAttribute('data-dark', theme === 'dark');
      button.title = theme === 'dark' ? button.dataset.lightLabel : button.dataset.darkLabel;
      button.setAttribute('aria-label', button.title);
      button.hidden = false;
    }
    window.dispatchEvent(new CustomEvent('themechange', { detail: theme }));
  }

  for (const button of buttons) {
    button.addEventListener('click', () => {
      const theme = button.hasAttribute('data-dark') ? 'light' : 'dark';
      root.dataset.theme = theme;
      update();
      try {
        localStorage.setItem(storageKey, theme);
      } catch {
        // The choice still works on this page when storage is disabled.
      }
    });
  }
  system.addEventListener('change', () => {
    if (!root.dataset.theme) update();
  });
  window.addEventListener('storage', (event) => {
    if (event.key !== storageKey && event.key !== null) return;
    if (event.newValue === 'dark' || event.newValue === 'light') root.dataset.theme = event.newValue;
    else delete root.dataset.theme;
    update();
  });
  update();
}

initTheme();

const mobileNav = document.querySelector('.site-mobile-nav');

if (mobileNav) {
  document.addEventListener('focusin', (event) => {
    if (mobileNav.open && !mobileNav.contains(event.target)) mobileNav.open = false;
  });

  // Tapping plain text or empty space does not move focus, so focusin alone leaves the menu open.
  // iOS Safari does not send click to the document from non-interactive elements, so listen for pointerdown.
  document.addEventListener('pointerdown', (event) => {
    if (mobileNav.open && !mobileNav.contains(event.target)) mobileNav.open = false;
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !mobileNav.open) return;
    event.preventDefault();
    mobileNav.open = false;
    mobileNav.querySelector('summary').focus();
  });
}
