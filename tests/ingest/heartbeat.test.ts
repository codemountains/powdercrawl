import assert from 'node:assert/strict';
import test from 'node:test';
import { ping } from '../../apps/heartbeat/src/ping';
import { type HeartbeatService, sendHeartbeat } from '../../apps/worker/src/ingest/shared/heartbeat';

test('an unset heartbeat URL sends nothing', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('OK'));
  assert.deepEqual(await ping(undefined), { outcome: 'unconfigured' });
  assert.deepEqual(await ping(''), { outcome: 'unconfigured' });
  assert.equal(fetch.mock.callCount(), 0);
});

test('the heartbeat Worker reports a monitor outage without the secret URL', async (t) => {
  const url = 'https://heartbeat.invalid/secret-token';
  t.mock.method(globalThis, 'fetch', async () => new Response('OK'));
  assert.deepEqual(await ping(url), { outcome: 'sent' });
  t.mock.method(globalThis, 'fetch', async () => new Response('no', { status: 503 }));
  assert.deepEqual(await ping(url), { outcome: 'rejected', status: 503 });
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('network down ' + url);
  });
  const unreachable = await ping(url);
  assert.deepEqual(unreachable, { outcome: 'unreachable', error: { name: 'TypeError' } });
  assert.doesNotMatch(JSON.stringify(unreachable), /secret-token/);
});

test('ingestion logs only failed heartbeats and never fails on them', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const service = (ping: HeartbeatService['ping']): HeartbeatService => ({ ping });
  await sendHeartbeat(undefined);
  await sendHeartbeat(service(async () => ({ outcome: 'sent' })));
  await sendHeartbeat(service(async () => ({ outcome: 'unconfigured' })));
  assert.equal(warn.mock.callCount(), 0);
  await sendHeartbeat(service(async () => ({ outcome: 'rejected', status: 503 })));
  await sendHeartbeat(service(async () => ({ outcome: 'unreachable', error: { name: 'TypeError' } })));
  await sendHeartbeat(
    service(async () => {
      throw new Error('Worker "powdercrawl-heartbeat-staging" not found');
    }),
  );
  assert.deepEqual(
    warn.mock.calls.map((call) => JSON.parse(String(call.arguments[0]))),
    [
      { operation: 'heartbeat', outcome: 'rejected', status: 503 },
      { operation: 'heartbeat', outcome: 'unreachable', error: { name: 'TypeError' } },
      {
        operation: 'heartbeat',
        outcome: 'unavailable',
        error: { name: 'Error', message: 'Worker "powdercrawl-heartbeat-staging" not found' },
      },
    ],
  );
});
