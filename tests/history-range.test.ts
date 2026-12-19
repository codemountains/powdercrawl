import assert from 'node:assert/strict';
import test from 'node:test';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { SnowData } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import type { Env } from '../apps/worker/src/env';
import worker from '../apps/worker/src/index';
import { createWebApp } from '../apps/worker/src/web';
import { cacheable } from '../apps/worker/src/web/cache';
import { database } from './support/database.ts';

const jst = (time: string) => Date.parse(time + ':00+09:00');
/** A JST wall time as results return it. */
const iso = (time: string) => time + ':00+09:00';
const now = jst('2026-12-18T06:30');
const origin = 'https://powder.example';
const hakuba = '48141';

/** Publishes Hakuba's 1-hour snowfall for every hour after from through to, as the ingest does. */
async function publishHours(db: D1Database, from: string, to: string, value: (hour: number) => number) {
  const statements = [];
  for (let hour = jst(from) + HOUR; hour <= jst(to); hour += HOUR) {
    statements.push(
      db
        .prepare("INSERT INTO hourly_snowfall VALUES (?,?,?,0,'observed',?,?)")
        .bind(hakuba, hour, value(hour), hour, hour),
      db
        .prepare('INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at) VALUES (?,?,?,?)')
        .bind(hour, 'test', 'digest-' + hour, hour),
    );
  }
  await db.batch(statements);
}

const snowfall = (history: Awaited<ReturnType<SnowData['history']>>) =>
  history!.observations.map((row) => [row.snowfall1h.observedAt, row.snowfall1h.value]);

test('a JST range returns the hours a snowfall total adds, across the JST date', async (t) => {
  const db = await database(t);
  // The from hour carries a large value so that including it would change the sum.
  await publishHours(db, '2026-12-17T12:00', '2026-12-18T06:00', (hour) =>
    hour === jst('2026-12-17T21:00') ? 50 : (hour / HOUR) % 3,
  );
  const data = new SnowData(db, origin, 'en', now);
  const range = { from: '2026-12-17T21:00', to: '2026-12-18T06:00' };
  const history = await data.history(hakuba, undefined, range);
  assert.ok(history);
  assert.equal(history.hours, 9);
  assert.equal(history.start, iso('2026-12-17T21:00'));
  assert.equal(history.end, iso('2026-12-18T06:00'));
  assert.deepEqual(
    history.observations.map((row) => row.snowfall1h.observedAt),
    Array.from({ length: 9 }, (_, index) => jstTimestamp(jst('2026-12-17T22:00') + index * HOUR)),
  );
  assert.equal(history.url, origin + '/en/stations/48141/hourly?from_jst=2026-12-17T21%3A00&to_jst=2026-12-18T06%3A00');
  const total = await data.snowfallTotals({ ...range, stationIds: [hakuba] });
  assert.equal(
    history.observations.reduce((sum, row) => sum + row.snowfall1h.value!, 0),
    total.rows[0].snowfall.value,
  );

  // Without to_jst the range ends at the latest history hour; hours count back from to_jst.
  const open = await data.history(hakuba, undefined, { from: '2026-12-18T03:00' });
  assert.equal(open?.end, iso('2026-12-18T06:00'));
  assert.equal(open?.url, origin + '/en/stations/48141/hourly?from_jst=2026-12-18T03%3A00&to_jst=2026-12-18T06%3A00');
  assert.deepEqual(snowfall(await data.history(hakuba, 2, { to: '2026-12-17T23:00' })), [
    [iso('2026-12-17T22:00'), (jst('2026-12-17T22:00') / HOUR) % 3],
    [iso('2026-12-17T23:00'), (jst('2026-12-17T23:00') / HOUR) % 3],
  ]);
  // The default window and its URL are unchanged.
  const latest = await data.history(hakuba);
  assert.equal(latest?.hours, 72);
  assert.equal(latest?.end, iso('2026-12-18T06:00'));
  assert.equal(latest?.url, origin + '/en/stations/48141/hourly');
});

test('a total returns start and end that read the same hours again after later hours publish', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-17T12:00', '2026-12-18T05:00', (hour) => (hour / HOUR) % 4);
  const before = new SnowData(db, origin, 'en', jst('2026-12-18T05:30'));
  const requests = {
    'both omitted': {},
    'from only': { from: '2026-12-17T16:00' },
    'to only': { to: '2026-12-18T03:00' },
    both: { from: '2026-12-17T21:00', to: '2026-12-18T05:00' },
  };
  const totals = new Map<string, Awaited<ReturnType<SnowData['snowfallTotals']>>>();
  for (const [name, request] of Object.entries(requests)) {
    totals.set(name, await before.snowfallTotals({ ...request, stationIds: [hakuba] }));
  }
  assert.deepEqual(Object.fromEntries([...totals].map(([name, total]) => [name, [total.start, total.end]])), {
    'both omitted': ['2026-12-17T21:00:00+09:00', '2026-12-18T05:00:00+09:00'],
    'from only': ['2026-12-17T16:00:00+09:00', '2026-12-18T05:00:00+09:00'],
    'to only': ['2026-12-17T21:00:00+09:00', '2026-12-18T03:00:00+09:00'],
    both: ['2026-12-17T21:00:00+09:00', '2026-12-18T05:00:00+09:00'],
  });

  // After 06:00 publishes, omitting times would move the end; passing start and end back does not.
  await publishHours(db, '2026-12-18T05:00', '2026-12-18T06:00', () => 7);
  const after = new SnowData(db, origin, 'en', now);
  for (const [name, total] of totals) {
    const range = { from: total.start, to: total.end };
    const again = await after.snowfallTotals({ ...range, stationIds: [hakuba] });
    assert.deepEqual([again.start, again.end, again.url], [total.start, total.end, total.url], name);
    assert.equal(again.rows[0].snowfall.value, total.rows[0].snowfall.value, name);
    const history = await after.history(hakuba, undefined, range);
    assert.deepEqual([history?.start, history?.end], [total.start, total.end], name);
    assert.equal(
      history?.observations.reduce((sum, row) => sum + row.snowfall1h.value!, 0),
      total.rows[0].snowfall.value,
      name,
    );
  }
  assert.equal((await after.snowfallTotals({ stationIds: [hakuba] })).end, '2026-12-18T06:00:00+09:00');
});

test('a JST range is rejected rather than shortened', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-18T00:00', '2026-12-18T06:00', () => 1);
  const data = new SnowData(db, origin, 'ja', now);
  const rejects = (hours: number | undefined, range: { from?: string; to?: string }, message: RegExp) =>
    assert.rejects(
      data.history(hakuba, hours, range),
      (error) => error instanceof RangeError && message.test(error.message),
    );
  await rejects(3, { from: '2026-12-18T03:00' }, /from_jst or hours/);
  await rejects(undefined, { to: '2026-12-18T07:00' }, /runs through 2026-12-18T06:00 JST/);
  await rejects(undefined, { from: '2026-12-18T06:00', to: '2026-12-18T06:00' }, /before to_jst/);
  await rejects(undefined, { from: '2026-12-18T06:00' }, /before the latest history hour, 2026-12-18T06:00 JST/);
  await rejects(undefined, { from: '2026-12-04T05:00' }, /within the last 336 hours/);
  await rejects(undefined, { to: '2026-12-04T06:00' }, /within the last 336 hours/);
  await rejects(undefined, { from: '2026-12-18T3:00' }, /YYYY-MM-DDTHH:00/);
  await rejects(undefined, { from: '2026-12-04T05:00' }, /from_jst 2026-12-04T06:00 JST or later/);
  // Hours counted back from to_jst must all be retained too, whether given or by default (#284).
  await rejects(24, { to: '2026-12-05T05:00' }, /within the last 336 hours/);
  await rejects(undefined, { to: '2026-12-05T05:00' }, /within the last 336 hours/);
  // The oldest retained start still works, and its citation URL opens the same hours.
  assert.equal((await data.history(hakuba, undefined, { from: '2026-12-04T06:00' }))?.hours, 336);
  assert.equal((await data.history(hakuba, undefined, { from: '2026-12-04T07:00' }))?.hours, 335);
  const oldest = await data.history(hakuba, 24, { to: '2026-12-05T06:00' });
  assert.equal(oldest?.hours, 24);
  assert.equal(oldest?.observations.length, 24);
  const cited = new URL(oldest!.url).searchParams;
  assert.equal(cited.get('from_jst'), '2026-12-04T06:00');
  const reopened = await data.history(hakuba, undefined, {
    from: cited.get('from_jst') ?? undefined,
    to: cited.get('to_jst') ?? undefined,
  });
  assert.deepEqual(
    reopened?.observations.map((o) => o.observedAt),
    oldest?.observations.map((o) => o.observedAt),
  );
});

test('a past JST range reads only its own hours', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-11T06:00', '2026-12-18T06:00', () => 1);
  const range = new SnowData(db, origin, 'ja', now);
  await range.history(hakuba, undefined, { from: '2026-12-12T21:00', to: '2026-12-13T06:00' });
  const week = new SnowData(db, origin, 'ja', now);
  await week.history(hakuba, 168);
  assert.ok(range.rowsRead * 5 < week.rowsRead, `range read ${range.rowsRead} rows, week ${week.rowsRead}`);
});

test('the hourly page, its Markdown and MCP serve the same range, linked from the totals', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-17T12:00', '2026-12-18T06:00', () => 2);
  t.mock.timers.enable({ apis: ['Date'], now });
  const env = {
    DB: db,
    REQUEST_LIMIT: { limit: async () => ({ success: true }) },
    READ_LIMIT: { limit: async () => ({ success: true }) },
    MCP_USAGE: { writeDataPoint() {} },
  } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const call = async (args: Record<string, unknown>) => {
    const response = await worker.fetch(
      new Request(origin + '/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'get_observation_history', arguments: args },
        }),
      }),
      env,
      ctx,
    );
    const { result } = (await response.json()) as {
      result: { isError?: boolean; structuredContent?: { url: string; start: string; observations: unknown[] } };
    };
    return result;
  };
  const range = { station_id: hakuba, from_jst: '2026-12-17T21:00', to_jst: '2026-12-18T06:00', lang: 'en' };
  const result = await call(range);
  assert.equal(result.isError, undefined);
  const history = result.structuredContent!;
  assert.equal(history.start, iso('2026-12-17T21:00'));
  assert.equal(history.observations.length, 9);
  assert.equal((await call({ ...range, hours: 3 })).isError, true);
  assert.equal((await call({ ...range, interval: 'daily' })).isError, true);

  const url = new URL(history.url);
  assert.ok(cacheable(url.pathname.replace(/^\/en/, ''), url));
  const app = createWebApp();
  const get = (target: string, accept = 'text/html') => app.request(target, { headers: { accept } }, env);
  const html = await get(history.url);
  const md = await get(history.url, 'text/markdown');
  assert.equal(html.status, 200);
  assert.equal(md.status, 200);
  const page = await html.text();
  const text = page.replace(/<[^>]+>/g, '');
  const markdown = await md.text();
  for (const body of [text, markdown]) {
    assert.ok(body.includes('Dec 17, 2026 21:00 JST – Dec 18, 2026 06:00 JST (9 hours)'), body);
  }
  const current = (body: string) =>
    Array.from(body.matchAll(/<a [^>]*aria-current="page"[^>]*>([^<]+)<\/a>/g), (m) => m[1]);
  assert.deepEqual(current(page), ['Hourly', 'Selected period'], 'the range is the selected period');

  // A counted-back window reads the same way, with its preset selected.
  const counted = await (await get(origin + '/en/stations/48141/hourly?hours=24')).text();
  assert.match(
    counted.replace(/<[^>]+>/g, ''),
    /Requested window\w{3} \d+, 2026 \d{2}:00 JST – \w{3} \d+, 2026 \d{2}:00 JST \(24 hours\)/,
  );
  assert.deepEqual(current(counted), ['Hourly', '24 hours']);
  assert.equal((await get(history.url.replace('?', '?hours=3&'))).status, 400);
  assert.equal((await get(origin + '/en/stations/48141/hourly?to_jst=2026-12-18T07%3A00')).status, 400);

  const totals = await (await get(origin + '/en/observations/snowfall-totals?station_ids=48141')).text();
  assert.ok(
    totals.includes(`<a href="${history.url.replace(/&/g, '&amp;')}" rel="nofollow">Hourly</a>`),
    'the totals link to the same hours',
  );
});
