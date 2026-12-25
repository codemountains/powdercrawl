import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { amedas } from '@powdercrawl/snow-data/jma/hourly-snowfall';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import type { Env } from '../../apps/worker/src/env';
import worker from '../../apps/worker/src/index';
import { database } from '../support/database.ts';

const jst = (time: string) => Date.parse(time + ':00+09:00');
const iso = (time: string) => time + ':00+09:00';
const now = jst('2026-12-18T06:30');
const origin = 'https://powder.example';
const hakuba = '48141';
const hachijojima = '44263';
/** A snow station that measures neither temperature nor wind. */
const sounkyo = '12471';
const period = { station_id: hakuba, from_jst: '2026-12-17T21:00', to_jst: '2026-12-18T06:00', lang: 'en' };
const snowfallOnly = { elements: ['snowfall1h'] };

type Row = Record<string, unknown> & { snowfall1h: Record<string, unknown> };
interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown> & { observations: Row[] };
}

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

test('old and current history inputs receive the same tool update separately from observations', async (t) => {
  const db = await database(t);
  await publishHours(db, period.from_jst, period.to_jst, () => [1, 0, 'observed']);
  const call = mcp(t, db);
  const old = await call({ station_id: hakuba, hours: 9 });
  const current = await call({ ...period, ...snowfallOnly });
  for (const result of [old, current]) {
    assert.ok(result.structuredContent);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    assert.ok(!('toolsRevision' in result.structuredContent));
    assert.equal(result.content.length, 2);
    assert.equal(result.content[1].type, 'text');
  }
  assert.deepEqual(old.content[1], current.content[1]);
  const update = JSON.parse(old.content[1].text);
  assert.ok(update.toolsRevision);
  assert.deepEqual(update.addedInputs.get_observation_history, ['from_jst', 'to_jst', 'elements']);
  assert.ok(update.addedTools.includes('get_snowfall_totals'));
});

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
  for (const row of narrowed.observations) assert.deepEqual(Object.keys(row), ['observedAt', 'snowfall1h']);
  assert.deepEqual(
    narrowed.observations.map((row) => row.observedAt),
    full.observations.map((row) => row.observedAt),
  );
  assert.deepEqual(
    narrowed.observations.map((row) => row.snowfall1h),
    full.observations.map((row) => row.snowfall1h),
  );
  const { observations: _rows, source, elements, unpublishedHours, ...context } = narrowed;
  const { observations: _fullRows, source: csvSource, ...fullContext } = full;
  assert.deepEqual(context, fullContext, 'station, period, availability and url are unchanged');
  assert.deepEqual(elements, ['snowfall1h']);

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
    assert.equal(result.content.length, 1);
    assert.match(result.content[0].text, message, JSON.stringify(args));
  };
  await rejected({ elements: ['snowDepth'] }, /expected one of "snowfall1h"/);
  await rejected({ elements: ['snow_depth'] }, /expected one of "snowfall1h"/);
  await rejected({ elements: ['windSpeed'] }, /expected one of "snowfall1h"/);
  await rejected({ elements: [] }, /elements/);
  await rejected({ elements: ['snowfall1h', 'snowfall1h'] }, /List each element once/);
  await rejected({ elements: 'snowfall1h' }, /elements/);
  await rejected({ interval: 'daily', ...snowfallOnly }, /elements with hourly history/);
  await rejected({ interval: 'daily', days: 2, ...snowfallOnly }, /elements with hourly history/);
  await rejected({ station_id: hachijojima, ...snowfallOnly }, /does not measure snow.*find_nearby_stations/);
  for (const name of ['temperature', 'wind']) {
    await rejected({ station_id: sounkyo, elements: [name] }, new RegExp(`does not measure ${name}.*"${name}"`));
  }
  await rejected({ station_id: sounkyo, elements: ['presentWeather'] }, /no weather codes.*weather_from_jst/);
  await rejected({ station_id: sounkyo, elements: ['snowfall1h', 'wind'] }, /does not measure wind/);

  assert.equal((await call({ station_id: hachijojima })).isError, undefined);
});

/** Hakuba's AMeDAS weather cells: temperature, wind direction and speed, humidity, sunshine, then a weather code. */
const weatherCells = (temperature: number, code?: number) => [
  temperature,
  0,
  2,
  0,
  3.4,
  1,
  90,
  0,
  0,
  0,
  ...(code === undefined ? [] : [code, 0]),
];

test('weather and precipitation elements keep those readings of the full row, hour by hour', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-17T21:00', '2026-12-18T06:00', (hour) => [
    hour < jst('2026-12-18T03:00') ? 2 : 0,
    0,
    'observed',
  ]);
  const statements = [];
  for (let hour = jst('2026-12-17T22:00'); hour <= jst('2026-12-18T06:00'); hour += HOUR) {
    const after = hour >= jst('2026-12-18T03:00');
    const code = hour === jst('2026-12-18T05:00') ? undefined : after ? 7 : 10;
    statements.push(
      db
        .prepare(`INSERT INTO observations
        (station_id,observed_at,snow_depth_status,snowfall_24h_status,extras,fetched_at,published_at)
        VALUES (?,?,'missing','missing',?,?,?)`)
        .bind(hakuba, hour, JSON.stringify({ preall: [after ? 1.5 : 0.5, 8] }), hour, hour),
      db
        .prepare("INSERT INTO hourly_weather VALUES ('48',?,?,?,?)")
        .bind(hour, JSON.stringify({ [hakuba]: weatherCells(after ? 1.2 : -3.5, code) }), hour, hour),
    );
  }
  await db.batch(statements);
  const call = mcp(t, db);
  const full = (await call(period)).structuredContent!;
  const elements = ['snowfall1h', 'temperature', 'wind', 'precipitation1h', 'presentWeather'];
  const result = await call({ ...period, elements });
  assert.equal(result.isError, undefined, result.content[0]?.text);
  const narrowed = result.structuredContent!;
  assert.deepEqual(narrowed.elements, elements);
  assert.equal(narrowed.source, full.source, 'precipitation is cited to the JMA CSV pages');
  assert.deepEqual(narrowed.unpublishedHours, []);

  assert.equal(narrowed.observations.length, 9);
  narrowed.observations.forEach((row, i) => {
    const whole = full.observations[i] as Row & {
      precipitationPeriods: { hours: number }[];
      weather: Record<string, unknown>;
    };
    const { relativeHumidity: _humidity, sunshineDuration: _sunshine, ...weather } = whole.weather;
    assert.deepEqual(row, {
      observedAt: whole.observedAt,
      snowfall1h: whole.snowfall1h,
      precipitation1h: whole.precipitationPeriods.find(({ hours }) => hours === 1),
      weather,
    });
  });
  const at = (time: string) =>
    narrowed.observations.find((row) => row.observedAt === iso(time)) as Row & {
      precipitation1h: Record<string, unknown>;
      weather: Record<string, Record<string, unknown>>;
    };
  const rain = at('2026-12-18T04:00');
  assert.deepEqual([rain.weather.temperature.value, rain.weather.presentWeather.label], [1.2, 'Rain']);
  assert.deepEqual(
    [rain.weather.windSpeed.value, rain.weather.windSpeed.quality, rain.weather.windDirection.value],
    [3.4, 1, 'NE'],
  );
  assert.deepEqual(
    [rain.precipitation1h.value, rain.precipitation1h.unit, rain.precipitation1h.quality],
    [1.5, 'mm', 8],
  );
  assert.equal('presentWeather' in at('2026-12-18T05:00').weather, false, 'an hour without a weather code has none');

  // Elements from the AMeDAS map alone are cited to it, and only snowfall1h lists unpublished hours.
  const weatherOnly = (await call({ ...period, elements: ['temperature'] })).structuredContent!;
  assert.equal(weatherOnly.source, amedas);
  assert.equal('unpublishedHours' in weatherOnly, false);
  for (const row of weatherOnly.observations) {
    assert.deepEqual(Object.keys(row), ['observedAt', 'weather']);
    assert.deepEqual(Object.keys(row.weather as object), [
      'observedAt',
      'fetchedAt',
      'publishedAt',
      'sourceUrl',
      'qualitySystem',
      'temperature',
    ]);
  }
});

test('weather elements work at a station without snow', async (t) => {
  const db = await database(t);
  const hour = jst('2026-12-18T06:00');
  await db
    .prepare("INSERT INTO hourly_weather VALUES ('44',?,?,?,?)")
    .bind(hour, JSON.stringify({ [hachijojima]: weatherCells(14.2, 1) }), hour, hour)
    .run();
  const call = mcp(t, db);
  const result = await call({
    station_id: hachijojima,
    hours: 1,
    elements: ['temperature', 'presentWeather'],
    lang: 'en',
  });
  assert.equal(result.isError, undefined, result.content[0]?.text);
  const [row] = result.structuredContent!.observations as (Row & {
    weather: Record<string, Record<string, unknown>>;
  })[];
  assert.deepEqual(
    [row.observedAt, row.weather.temperature.value, row.weather.presentWeather.label],
    [iso('2026-12-18T06:00'), 14.2, 'Cloudy'],
  );
  assert.equal('windSpeed' in row.weather, false);
});
