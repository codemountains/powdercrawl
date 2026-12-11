import assert from 'node:assert/strict';
import test from 'node:test';
import { sendHeartbeat } from '../apps/worker/src/ingest/shared/heartbeat';

test('an unset heartbeat URL sends nothing', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('OK'));
  await sendHeartbeat(undefined);
  await sendHeartbeat('');
  assert.equal(fetch.mock.callCount(), 0);
});

test('a monitor outage never fails ingestion or logs the secret URL', async (t) => {
  const url = 'https://heartbeat.invalid/secret-token';
  const warn = t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response('no', { status: 503 }));
  await sendHeartbeat(url);
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('network down ' + url);
  });
  await sendHeartbeat(url);
  assert.equal(warn.mock.callCount(), 2);
  for (const call of warn.mock.calls) assert.doesNotMatch(String(call.arguments[0]), /secret-token/);
  assert.deepEqual(
    warn.mock.calls.map((call) => JSON.parse(String(call.arguments[0]))),
    [
      { operation: 'heartbeat', outcome: 'rejected', status: 503 },
      { operation: 'heartbeat', outcome: 'unreachable', error: { name: 'TypeError' } },
    ],
  );
});
