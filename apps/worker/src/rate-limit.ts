import type { Env } from './env';
import type { Limit } from './observability';
import { snowCoverApi, weatherMapApi } from './web/model';

export const limitPeriodSeconds = 60;

export const rowsPerUnit = 10;

export function clientKey(address: string | null): string | undefined {
  if (!address) return undefined;
  if (!address.includes(':')) return address;
  let host: string;
  try {
    // The URL parser validates the address and writes it in canonical form.
    host = new URL('http://[' + address + ']/').hostname.slice(1, -1);
  } catch {
    return address;
  }
  const [head, tail] = host.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  return groups.slice(0, 4).join(':') + '::/64';
}

export async function checkBudgets(env: Env, key: string, pathname = ''): Promise<Limit | undefined> {
  // A weather animation loads many more files than a satellite pan. Keep the
  // two budgets separate and charge index lookups to the site as usual.
  if (pathname.startsWith(weatherMapApi + '/'))
    return (await env.WEATHER_MAP_LIMIT.limit({ key })).success ? undefined : 'weather-map';
  if (pathname.startsWith(snowCoverApi + '/') && pathname.endsWith('.png'))
    return (await env.SNOW_TILE_LIMIT.limit({ key })).success ? undefined : 'tiles';
  const [requests, reads] = await Promise.all([env.REQUEST_LIMIT.limit({ key }), env.READ_LIMIT.limit({ key })]);
  if (!requests.success) return 'requests';
  if (!reads.success) return env.READ_LIMIT_MODE === 'enforce' ? 'reads' : 'reads-shadow';
  return undefined;
}

export function chargeReads(env: Env, key: string, rowsRead: number) {
  const units = Math.ceil(rowsRead / rowsPerUnit) - 1;
  return units > 0 ? env.READ_LIMIT.limit({ key, delta: units }) : undefined;
}

export function tooManyRequests() {
  const headers = new Headers({ 'Retry-After': String(limitPeriodSeconds), 'Cache-Control': 'no-store' });
  // Browser-based MCP clients on any origin may connect, so they must be able to read the refusal.
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Expose-Headers', 'Retry-After');
  const message = 'Too many requests. Retry after ' + limitPeriodSeconds + ' seconds.';
  return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }, { status: 429, headers });
}
