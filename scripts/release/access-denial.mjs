export function isAccessDenial(response) {
  if ([401, 403].includes(response.status)) return true;
  const location = response.headers.get('location');
  if (response.status !== 302 || !location || !URL.canParse(location)) return false;
  const login = new URL(location);
  return (
    login.protocol === 'https:' &&
    login.hostname.endsWith('.cloudflareaccess.com') &&
    login.pathname.startsWith('/cdn-cgi/access/login/')
  );
}
