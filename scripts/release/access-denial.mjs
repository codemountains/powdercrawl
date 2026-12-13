export function isAccessLoginRedirect(response) {
  const location = response.headers.get('location');
  if (response.status !== 302 || !location || !URL.canParse(location)) return false;
  const login = new URL(location);
  return (
    login.protocol === 'https:' &&
    login.host.endsWith('.cloudflareaccess.com') &&
    login.pathname.startsWith('/cdn-cgi/access/login/')
  );
}
