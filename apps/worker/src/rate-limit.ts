/**
 * Per-client budgets that the Worker checks before it serves a request. REQUEST_LIMIT counts
 * requests. READ_LIMIT counts the D1 rows that each request read, because rows read are the
 * scarcest free allowance and one page can read a thousand times more than another. Both
 * bindings count per Cloudflare location and approximately, which is enough to stop abuse.
 */

import type { Env } from './env';
import type { Limit } from './observability';

/** The period of both budgets in the Wrangler configuration, which Retry-After repeats. */
export const limitPeriodSeconds = 60;

/** D1 rows that one unit of the read budget stands for. */
export const rowsPerUnit = 10;

/**
 * The budget key of a client: its IPv4 address, or the /64 network of its IPv6 address. A
 * subscriber or server usually holds a whole /64, so its addresses share one budget.
 */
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

/**
 * Spends one request and one read unit, and names the budget that the client has used up.
 * A read budget in use only logs while READ_LIMIT_MODE is not `enforce`.
 */
export async function checkBudgets(env: Env, key: string): Promise<Limit | undefined> {
  const [requests, reads] = await Promise.all([env.REQUEST_LIMIT.limit({ key }), env.READ_LIMIT.limit({ key })]);
  if (!requests.success) return 'requests';
  if (!reads.success) return env.READ_LIMIT_MODE === 'enforce' ? 'reads' : 'reads-shadow';
  return undefined;
}

/**
 * Charges the rest of what a served request read. The check spent one unit already, so a cached
 * page costs one unit. A request that reads past the limit is answered, and the next is refused.
 */
export function chargeReads(env: Env, key: string, rowsRead: number) {
  const units = Math.ceil(rowsRead / rowsPerUnit) - 1;
  return units > 0 ? env.READ_LIMIT.limit({ key, delta: units }) : undefined;
}

/** The answer to a request over a budget. MCP clients get a JSON-RPC error that they can show. */
export function tooManyRequests(mcp: boolean) {
  const headers = new Headers({ 'Retry-After': String(limitPeriodSeconds), 'Cache-Control': 'no-store' });
  if (!mcp) return new Response('Too many requests', { status: 429, headers });
  // Browser-based MCP clients on any origin may connect, so they must be able to read the refusal.
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Expose-Headers', 'Retry-After');
  const message = 'Too many requests. Retry after ' + limitPeriodSeconds + ' seconds.';
  return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }, { status: 429, headers });
}
