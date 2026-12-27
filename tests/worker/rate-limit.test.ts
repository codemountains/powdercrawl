import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Env } from '../../apps/worker/src/env';
import worker from '../../apps/worker/src/index';
import { chargeReads, checkBudgets, clientKey } from '../../apps/worker/src/rate-limit';

function budgets(requests: boolean, reads: boolean, mode?: string) {
  const calls: Array<{ budget: string } & RateLimitOptions> = [];
  const binding = (budget: string, success: boolean) => ({
    limit: async (options: RateLimitOptions) => {
      calls.push({ budget, ...options });
      return { success };
    },
  });
  const env = {
    REQUEST_LIMIT: binding('requests', requests),
    READ_LIMIT: binding('reads', reads),
    READ_LIMIT_MODE: mode,
  } as unknown as Env;
  return { env, calls };
}

test('IPv4 clients keep their address and IPv6 clients share their /64 network', () => {
  const cases: [string | null, string | undefined][] = [
    [null, undefined],
    ['', undefined],
    ['192.0.2.1', '192.0.2.1'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:DB8:0001:0002:ffff::1', '2001:db8:1:2::/64'],
    ['2001:db8:1:2::', '2001:db8:1:2::/64'],
    ['2001:db8:0:0:1:0:0:1', '2001:db8:0:0::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['64:ff9b::192.0.2.1', '64:ff9b:0:0::/64'],
    // Cloudflare sets the header, so anything unparsable is still one client's key.
    ['ZZ:not-an-address', 'ZZ:not-an-address'],
  ];
  for (const [address, key] of cases) assert.equal(clientKey(address), key, String(address));
});

test('the request budget refuses first, and the read budget refuses only when enforced', async () => {
  assert.equal(await checkBudgets(budgets(true, true, 'enforce').env, 'k'), undefined);
  assert.equal(await checkBudgets(budgets(false, false, 'enforce').env, 'k'), 'requests');
  assert.equal(await checkBudgets(budgets(true, false, 'enforce').env, 'k'), 'reads');
  assert.equal(await checkBudgets(budgets(true, false, 'shadow').env, 'k'), 'reads-shadow');
  assert.equal(await checkBudgets(budgets(true, false).env, 'k'), 'reads-shadow');

  const { env, calls } = budgets(true, true);
  await checkBudgets(env, '192.0.2.1');
  assert.deepEqual(calls, [
    { budget: 'requests', key: '192.0.2.1' },
    { budget: 'reads', key: '192.0.2.1' },
  ]);
});

test('a served request pays one read unit per ten rows, including the unit the check spent', async () => {
  const cases: [number, number[]][] = [
    [0, []],
    [10, []],
    [11, [1]],
    [95, [9]],
    [235, [23]],
  ];
  for (const [rowsRead, deltas] of cases) {
    const { env, calls } = budgets(true, true);
    await chargeReads(env, '192.0.2.1', rowsRead);
    assert.deepEqual(
      calls,
      deltas.map((delta) => ({ budget: 'reads', key: '192.0.2.1', delta })),
      String(rowsRead),
    );
  }
});

test('a refused client is told to retry after the period of all client limits in every environment', async () => {
  const refuse = { limit: async () => ({ success: false }) };
  const env = { DB: {}, REQUEST_LIMIT: refuse, READ_LIMIT: refuse } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const headers = { 'CF-Connecting-IP': '192.0.2.1' };
  const retryAfter = async (request: Request) => {
    const response = await worker.fetch(request, env, ctx);
    assert.equal(response.status, 429, request.url);
    return Number(response.headers.get('retry-after'));
  };
  const wait = await retryAfter(new Request('https://powder.example/stations/48141', { headers }));
  assert.equal(await retryAfter(new Request('https://powder.example/mcp', { method: 'POST', headers })), wait);
  const api = await worker.fetch(new Request('https://powder.example/api/snow-cover', { headers }), env, ctx);
  assert.equal(api.status, 429);
  assert.equal(Number(api.headers.get('retry-after')), wait);
  assert.equal(api.headers.get('access-control-allow-origin'), '*');
  assert.ok((await api.json()).error);

  type Environment = { name: string; ratelimits: { name: string; simple: { period: number } }[] };
  const config: Environment & { env: Record<string, Environment> } = JSON.parse(
    readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'),
  );
  for (const { name, ratelimits } of [config, ...Object.values(config.env)]) {
    const periods = Object.fromEntries(ratelimits.map((limit) => [limit.name, limit.simple.period]));
    assert.deepEqual(periods, { REQUEST_LIMIT: wait, READ_LIMIT: wait, FORECAST_LIMIT: wait }, name);
  }
});
