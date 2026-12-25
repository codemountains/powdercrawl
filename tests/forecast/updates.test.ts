import assert from 'node:assert/strict';
import test from 'node:test';
import { availability, outdated, refreshUpdates } from '../../apps/worker/src/forecast/updates.ts';

function store() {
  const writes: string[] = [];
  const rows = new Map<string, string>();
  const kv = {
    async get(key: string, format: string) {
      assert.equal(format, 'json');
      return JSON.parse(rows.get(key) ?? 'null');
    },
    async put(key: string, value: string) {
      rows.set(key, value);
      writes.push(key);
    },
  } as unknown as KVNamespace;
  return { kv, rows, writes };
}

const now = Date.parse('2026-12-22T06:45:00Z');
const minute = 60_000;

function published(ms: number) {
  return Response.json({ last_run_availability_time: ms / 1000, last_run_modification_time: ms / 1000 - 1200 });
}

test('all six component timestamps share one KV entry and expire only matching models after propagation', async () => {
  const urls = new Set<string>();
  for (const [domain, model] of [
    ['jma_msm', 'jma_seamless'],
    ['jma_gsm', 'jma_seamless'],
    ['ecmwf_ifs', 'ecmwf_ifs'],
    ['ncep_gfs013', 'gfs_seamless'],
    ['ncep_gfs025', 'gfs_seamless'],
    ['dwd_icon_global_native', 'icon_seamless'],
  ] as const) {
    const { kv, rows, writes } = store();
    const fetcher: typeof fetch = async (url) => {
      urls.add(String(url));
      return published(String(url).endsWith('/' + domain + '/static/meta.json') ? now : now - 90 * minute);
    };
    await refreshUpdates(kv, now, fetcher);
    await refreshUpdates(kv, now + minute, fetcher);
    assert.equal(rows.size, 1);
    assert.equal(writes.length, 1);
    assert.equal(urls.size, 6);
    assert.ok(urls.has(`https://api.open-meteo.com/data/${domain}/static/meta.json`));
    const ready = now + 10 * minute;
    const times = await availability(kv);
    const fetched = now - 30 * minute;
    assert.equal(outdated(times, model, fetched, ready - 1), false);
    assert.equal(outdated(times, model, fetched, ready), true);
    assert.equal(outdated(times, model, ready - 1, ready), true);
    assert.equal(outdated(times, model, ready, ready), false);
    const other = model === 'jma_seamless' ? 'ecmwf_ifs' : 'jma_seamless';
    assert.equal(outdated(times, other, fetched, ready), false);
  }
});

test('partial outages keep the last good update and a pending run cannot hide a ready run', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { kv } = store();
  await refreshUpdates(kv, now, async (url) =>
    published(String(url).includes('/jma_gsm/') ? now - 15 * minute : now - 60 * minute),
  );
  await refreshUpdates(kv, now, async (url) => {
    if (String(url).includes('/jma_msm/')) return published(now);
    if (String(url).includes('/jma_gsm/')) return new Response('missing', { status: 503 });
    if (String(url).includes('/ecmwf_ifs/')) return published(now - 20 * minute);
    if (String(url).includes('/ncep_gfs013/')) return published(now + 60 * minute);
    if (String(url).includes('/ncep_gfs025/')) return Response.json({ last_run_availability_time: 'invalid' });
    throw new Error('timeout');
  });
  const times = await availability(kv);
  const fetched = now - 30 * minute;
  assert.equal(outdated(times, 'jma_seamless', fetched, now), true);
  assert.equal(outdated(times, 'ecmwf_ifs', fetched, now), true);
  assert.equal(outdated(times, 'gfs_seamless', fetched, now + 90 * minute), false);
  assert.equal(outdated(times, 'icon_seamless', fetched, now + 90 * minute), false);
});

test('missing metadata and KV read failures leave the normal age limit in control', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { kv, rows, writes } = store();
  await refreshUpdates(kv, now, async () => new Response('invalid'));
  assert.equal(writes.length, 0);
  assert.deepEqual(await availability(kv), {});
  t.mock.method(kv, 'get', async () => {
    throw new Error('unavailable');
  });
  assert.deepEqual(await availability(kv), {});
  // A refresh that cannot read the stored times must not replace them.
  await assert.rejects(
    refreshUpdates(kv, now, async () => published(now)),
    /unavailable/,
  );
  assert.equal(rows.size, 0);
});
