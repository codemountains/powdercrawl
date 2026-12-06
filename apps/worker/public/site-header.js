const mobileNav = document.querySelector('.site-mobile-nav');

if (mobileNav) {
  document.addEventListener('focusin', (event) => {
    if (mobileNav.open && !mobileNav.contains(event.target)) mobileNav.open = false;
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !mobileNav.open) return;
    event.preventDefault();
    mobileNav.open = false;
    mobileNav.querySelector('summary').focus();
  });
}
