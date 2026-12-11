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
