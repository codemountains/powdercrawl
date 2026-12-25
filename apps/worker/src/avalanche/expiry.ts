// A suspended device can pause timers and performance.now() without hiding the page.
// Keep the original server-bounded timeout and also watch for jumps in wall time.
export const expiryWatcher = `
function watchExpiry(end, remaining, expire) {
  const wallEnd = Math.min(end, Date.now() + remaining);
  const deadline = setTimeout(expire, remaining);
  let wallTimer;
  function check() {
    clearTimeout(wallTimer);
    const left = wallEnd - Date.now();
    if (!(left > 0)) expire();
    else wallTimer = setTimeout(check, Math.min(left, 15000));
  }
  addEventListener('focus', check);
  document.addEventListener('resume', check);
  wallTimer = setTimeout(check, Math.min(remaining, 15000));
  return () => {
    clearTimeout(deadline);
    clearTimeout(wallTimer);
    removeEventListener('focus', check);
    document.removeEventListener('resume', check);
  };
}
`;
