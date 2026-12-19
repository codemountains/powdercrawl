import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { amedas } from '@powdercrawl/snow-data/jma/hourly-snowfall';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import type { Env } from '../apps/worker/src/env';
import worker from '../apps/worker/src/index';
import { database } from './support/database.ts';

const jst = (time: string) => Date.parse(time + ':00+09:00');
/** A JST wall time as results return it. */
const iso = (time: string) => time + ':00+09:00';
const now = jst('2026-12-18T06:30');
const origin = 'https://powder.example';
const hakuba = '48141';
const hachijojima = '44263';
const period = { station_id: hakuba, from_jst: '2026-12-17T21:00', to_jst: '2026-12-18T06:00', lang: 'en' };
const snowfallOnly = { elements: ['snowfall1h'] };

type Row = Record<string, unknown> & { snowfall1h: Record<string, unknown> };
interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown> & { observations: Row[] };
}

/**
 * Publishes Hakuba's 1-hour snowfall for every hour after from through to, as the ingest does: each
 * published hour has a row for the station, even a missing reading. Hours that reading() leaves out
 * stay unpublished.
 */
async function publishHours(
  db: D1Database,
  from: string,
  to: string,
  reading: (hour: number) => [number | null, number | null, string] | null,
) {
  const statements = [];
  for (let hour = jst(from) + HOUR; hour <= jst(to); hour += HOUR) {
    const cells = reading(hour);
    if (!cells) continue;
    statements.push(
      db.prepare('INSERT INTO hourly_snowfall VALUES (?,?,?,?,?,?,?)').bind(hakuba, hour, ...cells, hour, hour),
      db
        .prepare('INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at) VALUES (?,?,?,?)')
        .bind(hour, 'test', 'digest-' + hour, hour),
    );
  }
  await db.batch(statements);
}

function mcp(t: TestContext, db: D1Database) {
  t.mock.timers.enable({ apis: ['Date'], now });
  const env = {
    DB: db,
    REQUEST_LIMIT: { limit: async () => ({ success: true }) },
    READ_LIMIT: { limit: async () => ({ success: true }) },
    MCP_USAGE: { writeDataPoint() {} },
  } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  return async (args: Record<string, unknown>, name = 'get_observation_history') => {
    const response = await worker.fetch(
      new Request(origin + '/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }),
      env,
      ctx,
    );
    return ((await response.json()) as { result: ToolResult }).result;
  };
}

test('elements ["snowfall1h"] keeps every hour of the full history with only its 1-hour snowfall', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-17T12:00', '2026-12-18T06:00', (hour) => {
    if (hour === jst('2026-12-17T23:00')) return [2, 1, 'observed'];
    if (hour === jst('2026-12-18T00:00')) return [null, null, 'missing'];
    if (hour === jst('2026-12-18T01:00')) return null;
    return [(hour / HOUR) % 3, 0, 'observed'];
  });
  const call = mcp(t, db);
  const full = (await call(period)).structuredContent!;
  const result = await call({ ...period, ...snowfallOnly });
  assert.equal(result.isError, undefined, result.content[0]?.text);
  const narrowed = result.structuredContent!;

  assert.equal(narrowed.observations.length, 9);
  for (const row of narrowed.observations) assert.deepEqual(Object.keys(row), ['snowfall1h']);
  assert.deepEqual(
    narrowed.observations.map((row) => row.snowfall1h),
    full.observations.map((row) => row.snowfall1h),
  );
  const { observations: _rows, source, elements, unpublishedHours, ...context } = narrowed;
  const { observations: _fullRows, source: csvSource, ...fullContext } = full;
  assert.deepEqual(context, fullContext, 'station, period, availability and url are unchanged');
  assert.deepEqual(elements, ['snowfall1h']);

  // Every value left is AMeDAS 1-hour snowfall, so the source and unpublished hours match the totals.
  const totals = (await call({ ...period, station_ids: [hakuba], station_id: undefined }, 'get_snowfall_totals'))
    .structuredContent!;
  assert.notEqual(csvSource, amedas);
  assert.equal(source, amedas);
  assert.equal(source, totals.source);
  assert.deepEqual(unpublishedHours, [iso('2026-12-18T01:00')]);
  assert.deepEqual(unpublishedHours, totals.unpublishedHours);

  const at = (time: string) => narrowed.observations.find((row) => row.snowfall1h.observedAt === iso(time))!.snowfall1h;
  assert.equal(at('2026-12-17T23:00').quality, 1, 'quasi-normal readings keep their flag');
  const missing = at('2026-12-18T00:00');
  assert.deepEqual([missing.state, missing.value], ['missing', null], 'a published missing reading stays missing');
  assert.ok(missing.publishedAt && missing.sourceUrl, 'a published missing reading keeps its publication and source');
  const unpublished = at('2026-12-18T01:00');
  assert.deepEqual(
    [unpublished.state, unpublished.value, unpublished.publishedAt, unpublished.sourceUrl],
    ['missing', null, null, null],
    'an unpublished hour keeps its row, never 0 cm',
  );

  // Without elements the response is unchanged.
  assert.equal('elements' in full, false);
  assert.equal('unpublishedHours' in full, false);
  for (const key of ['snowDepth', 'snowfall24h', 'precipitationPeriods', 'snowfall1h']) {
    assert.ok(key in full.observations[0], key);
  }
});

test('elements ["snowfall1h"] reads the same hours as hours and the default window', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-14T06:00', '2026-12-18T06:00', (hour) => [(hour / HOUR) % 4, 0, 'observed']);
  const call = mcp(t, db);
  for (const window of [{ hours: 3 }, { hours: 3, to_jst: '2026-12-18T02:00' }, {}]) {
    const args = { station_id: hakuba, lang: 'ja', ...window };
    const full = (await call(args)).structuredContent!;
    const narrowed = (await call({ ...args, ...snowfallOnly })).structuredContent!;
    assert.deepEqual(
      narrowed.observations.map((row) => row.snowfall1h),
      full.observations.map((row) => row.snowfall1h),
      JSON.stringify(window),
    );
    assert.deepEqual(
      [narrowed.hours, narrowed.start, narrowed.end, narrowed.url, narrowed.unpublishedHours],
      [full.hours, full.start, full.end, full.url, []],
    );
  }
});

test('elements rejects unsupported values, daily history and stations without snow', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-17T21:00', '2026-12-18T06:00', () => [1, 0, 'observed']);
  const call = mcp(t, db);
  const rejected = async (args: Record<string, unknown>, message: RegExp) => {
    const result = await call({ station_id: hakuba, ...args });
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(result.content[0].text, message, JSON.stringify(args));
  };
  await rejected({ elements: ['snowDepth'] }, /expected "snowfall1h"/);
  await rejected({ elements: ['snow_depth'] }, /expected "snowfall1h"/);
  await rejected({ elements: [] }, /elements/);
  await rejected({ elements: ['snowfall1h', 'snowfall1h'] }, /List each element once/);
  await rejected({ elements: 'snowfall1h' }, /elements/);
  await rejected({ interval: 'daily', ...snowfallOnly }, /elements with hourly history/);
  await rejected({ interval: 'daily', days: 2, ...snowfallOnly }, /elements with hourly history/);
  await rejected({ station_id: hachijojima, ...snowfallOnly }, /does not measure snow.*find_nearby_stations/);

  // The same station without elements still answers.
  assert.equal((await call({ station_id: hachijojima })).isError, undefined);
});
