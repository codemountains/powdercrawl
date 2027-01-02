function initTheme() {
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const group = document.querySelector('footer .site-theme');
  if (!group) return;
  const buttons = group.querySelectorAll('button');
  const storageKey = 'powdercrawl-theme';

  function update() {
    const theme = root.dataset.theme ?? (system.matches ? 'dark' : 'light');
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.value === (root.dataset.theme ?? 'system')));
    }
    group.hidden = false;
    window.dispatchEvent(new CustomEvent('themechange', { detail: theme }));
  }

  for (const button of buttons) {
    button.addEventListener('click', () => {
      const theme = button.value;
      if (theme === 'system') delete root.dataset.theme;
      else root.dataset.theme = theme;
      update();
      try {
        if (theme === 'system') localStorage.removeItem(storageKey);
        else localStorage.setItem(storageKey, theme);
      } catch {}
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

function initStatus() {
  const link = document.querySelector('.site-status a');
  if (!link) return;
  const fallback = link.textContent;
  let timer;
  let visible = false;
  let pending = false;

  async function refresh() {
    if (pending) return;
    pending = true;
    let normal = false;
    try {
      const response = await fetch(new URL('index.json', link.href), {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) normal = (await response.json()).data?.attributes?.aggregate_state === 'operational';
    } catch {}
    pending = false;
    link.toggleAttribute('data-normal', normal);
    link.toggleAttribute('data-checked', true);
    link.textContent = normal ? 'All systems normal' : fallback;
    link.lang = normal ? 'en' : document.documentElement.lang;
  }

  function schedule() {
    clearInterval(timer);
    if (visible && !document.hidden) {
      void refresh();
      timer = setInterval(refresh, 60000);
    }
  }
  document.addEventListener('visibilitychange', schedule);
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    schedule();
  });
  observer.observe(link);
}

initTheme();
initStatus();

for (const menu of document.querySelectorAll('.site-dropdown, .site-mobile-nav')) {
  if (menu.matches('.site-mobile-nav')) {
    menu.addEventListener('toggle', () => {
      if (!menu.open) {
        for (const group of menu.querySelectorAll('details[open]')) group.open = false;
      }
    });
  }
  const closeFromOutside = (event) => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  };
  document.addEventListener('focusin', closeFromOutside);
  menu.addEventListener('click', (event) => {
    if (event.target.closest('a')) menu.open = false;
  });
  // Tapping plain text or empty space does not move focus, so focusin alone leaves the menu open.
  // iOS Safari does not send click to the document from non-interactive elements, so listen for pointerdown.
  document.addEventListener('pointerdown', closeFromOutside);

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !menu.open) return;
    event.preventDefault();
    menu.open = false;
    menu.querySelector('summary').focus();
  });

  // The Back button can restore this page as the reader left it, with the menu they used still open.
  window.addEventListener('pagehide', () => {
    menu.open = false;
  });
}
