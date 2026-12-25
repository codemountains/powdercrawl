import assert from 'node:assert/strict';
import test from 'node:test';
import type { Env } from '../../apps/worker/src/env';
import worker from '../../apps/worker/src/index';

const cron = '1-56/5 * * * *';

test('only quarter-hour ticks refresh model updates, and a failed refresh never stops ingestion', async (t) => {
  const lines: string[] = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    t.mock.method(console, level, (line: unknown) => lines.push(String(line)));
  }
  let reads = 0;
  // The stopped database shows that the sounding job still ran, and its failure still reaches the Cron result.
  const env = {
    FORECAST_ENABLED: 'true',
    RAW_WRITES_ENABLED: 'true',
    FORECAST_CACHE: {
      async get() {
        reads++;
        throw new Error('KV unavailable');
      },
    },
    DB: {
      prepare() {
        throw new Error('ingestion reached D1');
      },
    },
  } as unknown as Env;
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const run = async (minute: number, name = cron, overrides: Partial<Env> = {}) => {
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise) } as unknown as ExecutionContext;
    const scheduledTime = Date.UTC(2026, 11, 22, 3, minute);
    const controller = { cron: name, scheduledTime, noRetry() {} } as ScheduledController;
    await assert.rejects(worker.scheduled(controller, { ...env, ...overrides }, ctx), /ingestion reached D1/);
    // Rejects if the refresh failure escapes.
    await Promise.all(pending);
    return pending.length;
  };
  for (const minute of [1, 16, 31, 46]) assert.equal(await run(minute), 1);
  assert.equal(reads, 4);
  assert.equal(lines.filter((line) => line.includes('"forecast.metadata_error"')).length, 4);
  for (const minute of [6, 11, 21, 56]) assert.equal(await run(minute), 0);
  assert.equal(await run(1, cron, { FORECAST_ENABLED: 'false' }), 0);
  assert.equal(reads, 4);
});
