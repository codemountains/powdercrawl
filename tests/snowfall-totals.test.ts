import assert from 'node:assert/strict';
import test from 'node:test';
import { HOUR } from '@powdercrawl/snow-data/jma/source';
import { SnowData } from '@powdercrawl/snow-data/query';
import { formatJstHour } from '@powdercrawl/snow-data/query/hourly-time';
import type { Env } from '../apps/worker/src/env';
import worker from '../apps/worker/src/index';
import { createWebApp } from '../apps/worker/src/web';
import { cacheable } from '../apps/worker/src/web/cache';
import { database } from './support/database.ts';
import { applyMigrations } from './support/migrations.mjs';

type Reading = [value: number | null, quality: number | null, state: 'observed' | 'missing' | 'not_observed'];

const jst = (time: string) => Date.parse(time + ':00+09:00');
/** A JST wall time as results return it. */
const iso = (time: string) => time + ':00+09:00';
const now = jst('2026-12-18T06:30');

/** Publishes one hour as the ingest does: its rows, then the digest whose trigger copies them. */
function publish(db: D1Database, hour: number, readings: Record<string, Reading>) {
  return [
    ...Object.entries(readings).map(([id, [value, quality, state]]) =>
      db
        .prepare('INSERT INTO hourly_snowfall VALUES (?,?,?,?,?,?,?)')
        .bind(id, hour, value, quality, state, hour, hour),
    ),
    db
      .prepare('INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at) VALUES (?,?,?,?)')
      .bind(hour, 'test', 'digest-' + hour, hour),
  ];
}

/** Publishes every hour after from through to with readings chosen per hour. */
async function publishHours(
  db: D1Database,
  from: string,
  to: string,
  readings: (hour: number) => Record<string, Reading>,
) {
  const statements = [];
  for (let hour = jst(from) + HOUR; hour <= jst(to); hour += HOUR)
    statements.push(...publish(db, hour, readings(hour)));
  await db.batch(statements);
}

const observed = (value: number, quality = 0): Reading => [value, quality, 'observed'];

function summary(result: Awaited<ReturnType<SnowData['snowfallTotals']>>) {
  return result.rows.map(({ rank, station, snowfall }) => [
    rank,
    station.id,
    snowfall.value,
    snowfall.validCount,
    snowfall.quasiNormalCount,
  ]);
}

test('a total counts the hours after its start through its end, across the JST date', async (t) => {
  const db = await database(t);
  const start = jst('2026-12-17T21:00');
  // The start hour itself is outside the total.
  await publishHours(db, '2026-12-17T20:00', '2026-12-18T06:00', (hour) => ({
    '48141': observed(hour === start ? 50 : 1),
    '48156': observed(2),
  }));
  const data = new SnowData(db, 'https://powder.example', 'ja', now);
  const explicit = await data.snowfallTotals({ from: '2026-12-17T21:00', to: '2026-12-18T06:00' });
  assert.equal(explicit.start, iso('2026-12-17T21:00'));
  assert.equal(explicit.end, iso('2026-12-18T06:00'));
  assert.equal(explicit.hours, 9);
  assert.equal(explicit.latestPublishedAt, iso('2026-12-18T06:00'));
  assert.deepEqual(explicit.unpublishedHours, []);
  assert.deepEqual(summary(explicit), [
    [1, '48156', 18, 9, 0],
    [2, '48141', 9, 9, 0],
  ]);
  assert.equal(explicit.unit, 'cm');
  assert.equal(explicit.eligible, 2);
  assert.equal(explicit.excluded, explicit.total - 2);
  assert.equal(explicit.source, 'https://www.jma.go.jp/bosai/amedas/');
  assert.equal(
    explicit.url,
    'https://powder.example/observations/snowfall-totals?from_jst=2026-12-17T21%3A00&to_jst=2026-12-18T06%3A00',
  );
  // Overnight without times ends at the latest published hour and starts at 21:00 the day before.
  assert.deepEqual(await data.snowfallTotals(), explicit);
});

test('the default start is the latest 21:00 JST before the end', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-16T18:00', '2026-12-18T06:00', () => ({ '48141': observed(1) }));
  const data = new SnowData(db, 'https://powder.example', 'en', now);
  for (const [to, from, hours] of [
    ['2026-12-18T06:00', '2026-12-17T21:00', 9],
    ['2026-12-18T00:00', '2026-12-17T21:00', 3],
    ['2026-12-17T22:00', '2026-12-17T21:00', 1],
    ['2026-12-17T21:00', '2026-12-16T21:00', 24],
    ['2026-12-17T20:00', '2026-12-16T21:00', 23],
  ] as const) {
    const result = await data.snowfallTotals({ to });
    assert.equal(result.start, iso(from), to);
    assert.equal(result.hours, hours, to);
    assert.equal(result.rows[0].snowfall.value, hours, to);
  }
  const afternoon = await data.snowfallTotals({ from: '2026-12-17T16:00' });
  assert.equal(afternoon.end, iso('2026-12-18T06:00'));
  assert.equal(afternoon.rows[0].snowfall.value, 14);
  assert.match(afternoon.url, /^https:\/\/powder\.example\/en\/observations\/snowfall-totals\?from_jst=/);
});

test('the night questions in the MCP description resolve to the night the user means at any hour', async (t) => {
  const db = await database(t);
  const data = (asked: string) => new SnowData(db, 'https://powder.example', 'en', jst(asked));
  const window = async (asked: string, options: { from?: string; to?: string }) => {
    const result = await data(asked).snowfallTotals({ ...options, stationIds: ['48141'] });
    return [result.start, result.end, result.rows[0].snowfall.value];
  };
  const night = (from: string, to: string, hours: number) => [iso(from), iso(to), hours];
  // Each hour adds 1 cm, and each question is asked 30 minutes or less after the hour it reads.
  let published = '2026-12-18T18:00';
  const publishThrough = async (to: string) => {
    await publishHours(db, published, to, () => ({ '48141': observed(1) }));
    published = to;
  };

  // 06:30 on 19 December: last night is still running into this morning, and tonight is the same night.
  await publishThrough('2026-12-19T06:00');
  assert.deepEqual(
    await window('2026-12-19T06:30', { from: '2026-12-18T21:00' }),
    night('2026-12-18T21:00', '2026-12-19T06:00', 9),
  );
  assert.deepEqual(await window('2026-12-19T06:30', {}), night('2026-12-18T21:00', '2026-12-19T06:00', 9));

  // 21:00 on 19 December: last night ended at 09:00, and tonight has no hour yet.
  await publishThrough('2026-12-19T21:00');
  const lastNight = { from: '2026-12-18T21:00', to: '2026-12-19T09:00' };
  assert.deepEqual(await window('2026-12-19T21:30', lastNight), night('2026-12-18T21:00', '2026-12-19T09:00', 12));
  await assert.rejects(
    data('2026-12-19T21:30').snowfallTotals({ from: '2026-12-19T21:00' }),
    /before the latest published hour/,
  );

  // 22:00 on 19 December: the default start is tonight, so last night needs from_jst.
  await publishThrough('2026-12-19T22:00');
  assert.deepEqual(await window('2026-12-19T22:30', {}), night('2026-12-19T21:00', '2026-12-19T22:00', 1));
  assert.deepEqual(await window('2026-12-19T22:30', lastNight), night('2026-12-18T21:00', '2026-12-19T09:00', 12));
  assert.deepEqual(
    await window('2026-12-19T22:30', { from: '2026-12-19T21:00' }),
    night('2026-12-19T21:00', '2026-12-19T22:00', 1),
  );
  // Since last night is 25 hours: one station's total splits at 21:00 today.
  await assert.rejects(data('2026-12-19T22:30').snowfallTotals({ from: '2026-12-18T21:00' }), /at most 24 hours/);
  const day = await window('2026-12-19T22:30', { from: '2026-12-18T21:00', to: '2026-12-19T21:00' });
  const tonight = await window('2026-12-19T22:30', { from: '2026-12-19T21:00' });
  assert.equal(Number(day[2]) + Number(tonight[2]), 25);

  // Ten minutes after midnight, 23:00 is the latest hour: yesterday's date is the 19th, and its night has begun.
  await publishThrough('2026-12-19T23:00');
  assert.deepEqual(
    await window('2026-12-20T00:10', { from: '2026-12-19T21:00' }),
    night('2026-12-19T21:00', '2026-12-19T23:00', 2),
  );
  assert.deepEqual(await window('2026-12-20T00:10', {}), night('2026-12-19T21:00', '2026-12-19T23:00', 2));
});

test('a missing, unobserved or AQC 4 hour leaves a station without a total instead of a zero', async (t) => {
  const db = await database(t);
  const gap = jst('2026-12-18T03:00');
  await publishHours(db, '2026-12-17T21:00', '2026-12-18T06:00', (hour) => {
    const readings: Record<string, Reading> = {
      '48141': observed(1),
      '48156': hour === gap ? observed(3, 4) : observed(1),
      '48097': hour === gap ? [null, null, 'missing'] : observed(1),
      '48216': hour === gap ? [null, 7, 'not_observed'] : observed(1),
    };
    // 48191 has no row at all for the gap hour.
    if (hour !== gap) readings['48191'] = observed(1);
    return readings;
  });
  const data = new SnowData(db, 'https://powder.example', 'ja', now);
  const ranking = await data.snowfallTotals();
  assert.deepEqual(summary(ranking), [[1, '48141', 9, 9, 0]]);
  assert.equal(ranking.eligible, 1);
  assert.equal(ranking.excluded, ranking.total - 1);

  const ids = ['48097', '48141', '48156', '48191', '48216', '99999'];
  const compared = await data.snowfallTotals({ stationIds: ids });
  assert.deepEqual(summary(compared), [
    [1, '48141', 9, 9, 0],
    [null, '48097', null, 8, 0],
    [null, '48156', null, 8, 0],
    [null, '48191', null, 8, 0],
    [null, '48216', null, 8, 0],
  ]);
  assert.deepEqual(compared.missingStationIds, ['99999']);
  assert.equal(compared.total, 5);
  assert.equal(compared.excluded, 4);
  assert.equal(
    compared.url,
    'https://powder.example/observations/snowfall-totals?from_jst=2026-12-17T21%3A00&to_jst=2026-12-18T06%3A00&station_ids=48097%2C48141%2C48156%2C48191%2C48216%2C99999',
  );
});

test('an unpublished hour inside the period leaves every station without a total', async (t) => {
  const db = await database(t);
  const gap = jst('2026-12-18T02:00');
  await publishHours(db, '2026-12-17T21:00', '2026-12-18T06:00', () => ({ '48141': observed(1) }));
  // A failed attempt keeps a row without a digest.
  await db.batch([
    db.prepare('DELETE FROM hourly_snowfall WHERE observed_at=?').bind(gap),
    db.prepare('UPDATE hourly_snowfall_ingests SET digest=NULL, readings=NULL WHERE observed_at=?').bind(gap),
  ]);
  const data = new SnowData(db, 'https://powder.example', 'ja', now);
  const result = await data.snowfallTotals({ stationIds: ['48141'] });
  assert.deepEqual(result.unpublishedHours, [iso('2026-12-18T02:00')]);
  assert.deepEqual(summary(result), [[null, '48141', null, 8, 0]]);
  assert.deepEqual((await data.snowfallTotals()).rows, []);
});

test('equal totals share a rank, zero totals rank and quasi-normal hours are counted', async (t) => {
  const db = await database(t);
  const quasi = [jst('2026-12-18T01:00'), jst('2026-12-18T04:00')];
  await publishHours(db, '2026-12-17T21:00', '2026-12-18T06:00', (hour) => ({
    '48141': observed(0),
    '48156': observed(0),
    '48097': observed(1, quasi.includes(hour) ? 1 : 0),
    '48191': observed(1),
  }));
  const data = new SnowData(db, 'https://powder.example', 'ja', now);
  assert.deepEqual(summary(await data.snowfallTotals({ region: 'nagano' })), [
    [1, '48097', 9, 9, 2],
    [1, '48191', 9, 9, 0],
    [3, '48141', 0, 9, 0],
    [3, '48156', 0, 9, 0],
  ]);
  assert.deepEqual(summary(await data.snowfallTotals({ stationIds: ['48156', '48141'] })), [
    [1, '48141', 0, 9, 0],
    [1, '48156', 0, 9, 0],
  ]);
  const limited = await data.snowfallTotals({ region: 'nagano', limit: 1 });
  assert.equal(limited.rows.length, 1);
  assert.equal(limited.eligible, 4);
  assert.match(limited.url, /&region=nagano&limit=1$/);
});

test('a limit that cuts a tie counts the tied stations it leaves out, apart from excluded ones', async (t) => {
  const db = await database(t);
  // One case per hour, each read as a 1-hour period.
  const cases: Record<string, Record<string, Reading>> = {
    // Sugadaira's 16 cm has AQC 2, so it is excluded rather than tied.
    '2026-12-18T03:00': {
      '48141': observed(23),
      '48097': observed(16),
      '48156': observed(16),
      '48191': observed(5),
      '48216': observed(16, 2),
    },
    // Two stations share the most.
    '2026-12-18T04:00': { '48097': observed(16), '48156': observed(16), '48141': observed(5) },
    // No snow fell at any station with a reading.
    '2026-12-18T05:00': { '48097': observed(0), '48141': observed(0), '48156': observed(0), '48191': observed(0) },
    // No station has a usable reading.
    '2026-12-18T06:00': { '48141': [null, null, 'missing'] },
  };
  await publishHours(db, '2026-12-18T02:00', '2026-12-18T06:00', (hour) => cases[formatJstHour(hour)]);
  const data = new SnowData(db, 'https://powder.example', 'en', now);
  const cut = (result: Awaited<ReturnType<SnowData['snowfallTotals']>>) => {
    assert.equal(result.excluded, result.total - result.eligible);
    return [
      result.rows.map(({ rank, station, snowfall }) => [rank, station.id, snowfall.value]),
      result.omittedTiedStations,
      result.eligible,
    ];
  };
  const ranked = async (to: string, limit: number) =>
    cut(await data.snowfallTotals({ from: formatJstHour(jst(to) - HOUR), to, region: 'nagano', limit }));
  const top = [1, '48141', 23];
  const second = [2, '48097', 16];
  assert.deepEqual(await ranked('2026-12-18T03:00', 2), [[top, second], 1, 4]);
  // Japan cuts the same tie, since only these stations have readings.
  assert.deepEqual(cut(await data.snowfallTotals({ from: '2026-12-18T02:00', to: '2026-12-18T03:00', limit: 2 })), [
    [top, second],
    1,
    4,
  ]);
  assert.deepEqual(await ranked('2026-12-18T03:00', 3), [[top, second, [2, '48156', 16]], 0, 4]);
  assert.deepEqual(await ranked('2026-12-18T03:00', 1), [[top], 0, 4]);
  assert.deepEqual(await ranked('2026-12-18T04:00', 1), [[[1, '48097', 16]], 1, 3]);
  assert.deepEqual(await ranked('2026-12-18T05:00', 2), [
    [
      [1, '48097', 0],
      [1, '48141', 0],
    ],
    2,
    4,
  ]);
  assert.deepEqual(await ranked('2026-12-18T06:00', 2), [[], 0, 0]);
  // A comparison returns every requested station, so it leaves no tie out.
  const compared = await data.snowfallTotals({
    from: '2026-12-18T03:00',
    to: '2026-12-18T04:00',
    stationIds: ['48156', '48097'],
  });
  assert.deepEqual(summary(compared), [
    [1, '48097', 16, 1, 0],
    [1, '48156', 16, 1, 0],
  ]);
  assert.equal(compared.omittedTiedStations, 0);

  // Both page formats state the stations left out with the counts.
  t.mock.timers.enable({ apis: ['Date'], now });
  const env = {
    DB: db,
    REQUEST_LIMIT: { limit: async () => ({ success: true }) },
    READ_LIMIT: { limit: async () => ({ success: true }) },
  } as unknown as Env;
  const app = createWebApp();
  const page = async (path: string, from: string, to: string) => {
    const query = new URLSearchParams({ from_jst: from, to_jst: to, region: 'nagano', limit: '2' });
    const url = 'https://powder.example' + path + '/observations/snowfall-totals?' + query;
    const bodies = [];
    for (const accept of ['text/html', 'text/markdown']) {
      const response = await app.request(url, { headers: { accept } }, env);
      assert.equal(response.status, 200, url);
      bodies.push(accept === 'text/html' ? (await response.text()).replace(/<[^>]+>/g, '') : await response.text());
    }
    return bodies;
  };
  for (const [path, from, to, expected] of [
    [
      '/en',
      '2026-12-18T02:00',
      '2026-12-18T03:00',
      '13 stations considered, 4 eligible, 9 excluded. 1 more station shares rank 2 but is not shown because of the limit.',
    ],
    [
      '',
      '2026-12-18T02:00',
      '2026-12-18T03:00',
      '対象 13地点、採用 4地点、除外 9地点。2位と同順位の地点がほかに1地点ありますが、表示件数の上限により省略しています。',
    ],
    [
      '/en',
      '2026-12-18T04:00',
      '2026-12-18T05:00',
      '2 more stations share rank 1 but are not shown because of the limit.',
    ],
  ]) {
    for (const body of await page(path, from, to)) assert.ok(body.includes(expected), expected);
  }
  // Both stations tied for the most fit within the limit, so nothing is left out.
  for (const body of await page('/en', '2026-12-18T03:00', '2026-12-18T04:00')) {
    assert.ok(body.includes('13 stations considered, 3 eligible, 10 excluded.'));
    assert.ok(!body.includes('because of the limit'));
  }
});

test('a region ranks only its own stations', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-17T21:00', '2026-12-18T06:00', () => ({
    '48141': observed(1),
    '12442': observed(5),
  }));
  const data = new SnowData(db, 'https://powder.example', 'ja', now);
  const nagano = await data.snowfallTotals({ region: '長野県' });
  const stations = await db
    .prepare("SELECT count(*) AS n FROM stations WHERE is_active=1 AND snow_id IS NOT NULL AND prefecture_id='nagano'")
    .first<number>('n');
  assert.equal(nagano.total, stations);
  assert.deepEqual(summary(nagano), [[1, '48141', 9, 9, 0]]);
  assert.match(nagano.url, /&region=nagano$/);
  assert.deepEqual(
    summary(await data.snowfallTotals()).map((row) => row[1]),
    ['12442', '48141'],
  );
});

test('a period must end by the latest published hour, last at most 24 hours and stay retained', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-03T00:00', '2026-12-18T06:00', () => ({ '48141': observed(1) }));
  const data = new SnowData(db, 'https://powder.example', 'ja', now);
  await assert.rejects(data.snowfallTotals({ to: '2026-12-18T07:00' }), {
    name: 'RangeError',
    message: /published through 2026-12-18T06:00 JST/,
  });
  await assert.rejects(data.snowfallTotals({ from: '2026-12-17T05:00', to: '2026-12-18T06:00' }), /at most 24 hours/);
  await assert.rejects(data.snowfallTotals({ from: '2026-12-17T05:00' }), /at most 24 hours/);
  await assert.rejects(data.snowfallTotals({ from: '2026-12-18T06:00', to: '2026-12-18T06:00' }), /before to_jst/);
  await assert.rejects(data.snowfallTotals({ from: '2026-12-18T06:00' }), /before the latest published hour/);
  // Retained hours end 336 hours before now, at 06:30 on 4 December.
  await assert.rejects(data.snowfallTotals({ from: '2026-12-04T05:00', to: '2026-12-04T08:00' }), /336 hours/);
  assert.equal((await data.snowfallTotals({ from: '2026-12-04T06:00', to: '2026-12-04T08:00' })).eligible, 1);
  for (const time of ['2026-12-18T06:30', '2026-12-18 06:00', '2026-12-32T06:00']) {
    await assert.rejects(data.snowfallTotals({ to: time }), /whole JST hour/);
  }
  await assert.rejects(data.snowfallTotals({ stationIds: ['48141'], region: 'nagano' }), /without region or limit/);
  await assert.rejects(data.snowfallTotals({ stationIds: ['48141'], limit: 5 }), /without region or limit/);
  await assert.rejects(data.snowfallTotals({ stationIds: ['48141', '48141'] }), /distinct/);
  await assert.rejects(data.snowfallTotals({ stationIds: [] }), /station count/);
  await assert.rejects(data.snowfallTotals({ limit: 101 }), /limit/);
  await assert.rejects(data.snowfallTotals({ region: 'atlantis' }), /Unknown region/);
});

test('with nothing published, an open period ends at the expected hour and ranks no station', async (t) => {
  const db = await database(t);
  const data = new SnowData(db, 'https://powder.example', 'ja', now);
  const result = await data.snowfallTotals();
  assert.equal(result.latestPublishedAt, null);
  assert.equal(result.end, iso('2026-12-18T05:00'));
  assert.equal(result.unpublishedHours.length, 8);
  assert.deepEqual(result.rows, []);
  assert.equal(result.excluded, result.total);
  await assert.rejects(data.snowfallTotals({ to: '2026-12-18T05:00' }), /No hourly snowfall/);
});

test('a national 24-hour total reads one row per hour, not one per station and hour', async (t) => {
  const db = await database(t);
  const statements = [];
  for (let hour = jst('2026-12-17T07:00'); hour <= jst('2026-12-18T06:00'); hour += HOUR) {
    statements.push(
      db
        .prepare(`INSERT INTO hourly_snowfall SELECT id,?1,1,0,'observed',?1,?1 FROM stations
        WHERE is_active=1 AND snow_id IS NOT NULL`)
        .bind(hour),
      db
        .prepare('INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at) VALUES (?,?,?,?)')
        .bind(hour, 'test', 'digest', hour),
    );
  }
  await db.batch(statements);
  const snowStations = (await db
    .prepare('SELECT count(*) AS n FROM stations WHERE is_active=1 AND snow_id IS NOT NULL')
    .first<number>('n'))!;
  const data = new SnowData(db, 'https://powder.example', 'ja', now);
  const result = await data.snowfallTotals({ from: '2026-12-17T06:00', to: '2026-12-18T06:00', limit: 100 });
  assert.equal(result.eligible, snowStations);
  assert.equal(result.rows[0].snowfall.value, 24);
  // Each station once, each hour's copy once and the latest published hour.
  assert.equal(data.rowsRead, snowStations + 24 + 1);
});

/** Stores 24 hours of readings for every snow station, the size a full scan would show. */
async function storeDay(db: D1Database, digests: boolean) {
  const hours = Array.from({ length: 24 }, (_, i) => jst('2026-12-17T07:00') + i * HOUR);
  await db.batch(
    hours.flatMap((hour) => [
      db
        .prepare(`INSERT INTO hourly_snowfall SELECT id,?1,1,0,'observed',?1,?1 FROM stations
        WHERE is_active=1 AND snow_id IS NOT NULL`)
        .bind(hour),
      ...(digests ? [db.prepare("INSERT INTO hourly_snowfall_ingests VALUES (?1,'test','digest',?1)").bind(hour)] : []),
    ]),
  );
  const count = async (sql: string) => (await db.prepare(sql).first<number>('n'))!;
  return {
    hours,
    stations: await count('SELECT count(*) AS n FROM stations'),
    perHour: await count('SELECT count(*) AS n FROM stations WHERE is_active=1 AND snow_id IS NOT NULL'),
  };
}

test('copying a published hour reads that hour by primary key, not every stored hour', async (t) => {
  const db = await database(t);
  const { hours, stations, perHour } = await storeDay(db, false);
  const hour = hours.at(-1)!;
  const added = await db
    .prepare('INSERT INTO hourly_snowfall_ingests(observed_at,source_url,digest,last_attempt_at) VALUES (?1,?2,?3,?1)')
    .bind(hour, 'test', 'first')
    .run();
  const revised = await db
    .prepare('UPDATE hourly_snowfall_ingests SET digest=? WHERE observed_at=?')
    .bind('second', hour)
    .run();
  const readings = await db
    .prepare('SELECT readings FROM hourly_snowfall_ingests WHERE observed_at=?')
    .bind(hour)
    .first<string>('readings');
  assert.equal(Object.keys(JSON.parse(readings!)).length, perHour);
  // The station IDs and this hour's rows. Reading any other hour would cross the bound.
  for (const { meta } of [added, revised]) assert.ok(meta.rows_read < stations + 2 * perHour, String(meta.rows_read));
});

test('the migration copies each published hour by primary key', async (t) => {
  const db = await database(t, (file) => file < '0023');
  const { hours, stations, perHour } = await storeDay(db, true);
  const results = await applyMigrations(db, (file: string) => file.startsWith('0023'));
  const backfill = results.at(-1)!.meta.rows_read;
  // Per hour, the station IDs and that hour's rows, as the triggers read them.
  assert.ok(backfill < hours.length * (stations + 2 * perHour), String(backfill));
  const copied = await db
    .prepare('SELECT count(*) AS n FROM hourly_snowfall_ingests WHERE readings IS NOT NULL')
    .first<number>('n');
  assert.equal(copied, hours.length);
});

test('the migration copies the readings of hours published before it', async (t) => {
  const db = await database(t, (file) => file < '0023');
  const hour = jst('2026-12-18T06:00');
  await db.batch([
    db.prepare("INSERT INTO hourly_snowfall VALUES ('48141',?1,2,1,'observed',?1,?1)").bind(hour),
    db.prepare("INSERT INTO hourly_snowfall VALUES ('48156',?1,NULL,NULL,'missing',?1,?1)").bind(hour),
    db.prepare("INSERT INTO hourly_snowfall_ingests VALUES (?1,'test','digest',?1)").bind(hour),
    // A failed attempt has no digest and stays without readings.
    db.prepare("INSERT INTO hourly_snowfall_ingests VALUES (?1,'test',NULL,?1)").bind(hour + HOUR),
  ]);
  await applyMigrations(db, (file: string) => file >= '0023');
  const rows = await db.prepare('SELECT observed_at, readings FROM hourly_snowfall_ingests ORDER BY observed_at').all();
  assert.deepEqual(rows.results, [
    { observed_at: hour, readings: JSON.stringify({ '48141': [2, 1, 'observed'], '48156': [null, null, 'missing'] }) },
    { observed_at: hour + HOUR, readings: null },
  ]);
});

test('HTML, Markdown and MCP show the same totals at canonical URLs', async (t) => {
  const db = await database(t);
  await publishHours(db, '2026-12-17T16:00', '2026-12-18T06:00', (hour) => ({
    '48141': observed(hour > jst('2026-12-17T21:00') ? 2 : 1, hour === jst('2026-12-18T03:00') ? 1 : 0),
    '48156': observed(1),
  }));
  t.mock.timers.enable({ apis: ['Date'], now });
  const origin = 'https://powder.example';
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
          params: { name: 'get_snowfall_totals', arguments: args },
        }),
      }),
      env,
      ctx,
    );
    const { result } = (await response.json()) as {
      result: { isError?: boolean; structuredContent?: unknown; content: { text: string }[] };
    };
    return result as typeof result & { structuredContent: Awaited<ReturnType<SnowData['snowfallTotals']>> };
  };
  const app = createWebApp();
  const get = (url: string, accept = 'text/html') => app.request(url, { headers: { accept } }, env);
  /** The HTML, its text without tags, and the Markdown of one URL. */
  const formats = async (url: string) => {
    const html = await get(url);
    const md = await get(url, 'text/markdown');
    assert.equal(html.status, 200, url);
    assert.equal(md.status, 200, url);
    const markup = await html.text();
    return [markup, markup.replace(/<[^>]+>/g, ''), await md.text()];
  };
  const path = '/en/observations/snowfall-totals';

  const ranked = await call({ region: '長野県', limit: 3, lang: 'en' });
  assert.equal(ranked.isError, undefined);
  const totals = ranked.structuredContent;
  const direct = await new SnowData(db, origin, 'en', now).snowfallTotals({ region: 'nagano', limit: 3 });
  assert.deepEqual(totals, JSON.parse(JSON.stringify(direct)));
  assert.equal(
    totals.url,
    origin + path + '?from_jst=2026-12-17T21%3A00&to_jst=2026-12-18T06%3A00&region=nagano&limit=3',
  );
  assert.deepEqual(summary(totals), [
    [1, '48141', 18, 9, 1],
    [2, '48156', 9, 9, 0],
  ]);
  assert.ok(cacheable('/observations/snowfall-totals', new URL(totals.url)));
  const [html, text, md] = await formats(totals.url);
  for (const body of [text, md]) {
    for (const expected of [
      'Nagano time-window snowfall ranking',
      '18 cm',
      '9 cm',
      '9 / 9',
      '13 stations considered, 2 eligible, 11 excluded.',
    ]) {
      assert.ok(body.includes(expected), expected);
    }
  }
  assert.ok(md.includes('Readings added: Dec 17, 2026 22:00 JST – Dec 18, 2026 06:00 JST (9 readings)'));
  const [, , single] = await formats(
    origin + path + '?from_jst=2026-12-18T05%3A00&to_jst=2026-12-18T06%3A00&region=nagano',
  );
  assert.ok(single.includes('Readings added: Dec 18, 2026 06:00 JST (1 reading)'));
  // The default start keeps the fixed end; the afternoon and early-morning starts pin both ends.
  const afternoon = path + '?from_jst=2026-12-17T16%3A00&to_jst=2026-12-18T06%3A00&region=nagano&limit=3';
  assert.ok(html.includes('<a href="' + afternoon.replaceAll('&', '&amp;') + '">From 16:00</a>'));
  assert.ok(
    html.includes(
      '<a href="' +
        path +
        '?to_jst=2026-12-18T06%3A00&amp;region=nagano&amp;limit=3" aria-current="page">From 21:00</a>',
    ),
  );
  const dawn = path + '?from_jst=2026-12-18T03%3A00&to_jst=2026-12-18T06%3A00&region=nagano&limit=3';
  assert.ok(html.includes('<a href="' + dawn.replaceAll('&', '&amp;') + '">From 03:00</a>'));
  const [dawnHtml, , dawnMd] = await formats(origin + dawn);
  assert.ok(dawnHtml.includes('<a href="' + dawn.replaceAll('&', '&amp;') + '" aria-current="page">From 03:00</a>'));
  assert.ok(dawnMd.includes('Readings added: Dec 18, 2026 04:00 JST – Dec 18, 2026 06:00 JST (3 readings)'));
  const japaneseDawn = await (await get(origin + dawn.replace('/en/', '/'))).text();
  assert.ok(japaneseDawn.includes('aria-current="page">3時から</a>'));
  const longer = await call({
    from_jst: '2026-12-17T16:00',
    to_jst: '2026-12-18T06:00',
    region: 'nagano',
    limit: 3,
    lang: 'en',
  });
  assert.equal(longer.structuredContent.url, origin + afternoon);
  assert.deepEqual(summary(longer.structuredContent), [
    [1, '48141', 23, 14, 1],
    [2, '48156', 14, 14, 0],
  ]);
  const [, longerText] = await formats(origin + afternoon);
  assert.ok(longerText.includes('23 cm') && longerText.includes('14 / 14'));

  const compared = (await call({ station_ids: ['48156', '99999', '48141'], lang: 'en' })).structuredContent;
  assert.equal(
    compared.url,
    origin + path + '?from_jst=2026-12-17T21%3A00&to_jst=2026-12-18T06%3A00&station_ids=48156%2C99999%2C48141',
  );
  assert.deepEqual(compared.missingStationIds, ['99999']);
  const [, , comparedMd] = await formats(compared.url);
  for (const expected of [
    'Time-window snowfall by station',
    'Requested station numbers: 48156, 99999, 48141',
    'Station numbers absent from the directory: 99999',
  ]) {
    assert.ok(comparedMd.includes(expected), expected);
  }

  // A raw colon, another order or a returned time redirects once to the cited spelling.
  const raw = await get(origin + path + '?region=nagano&from_jst=2026-12-17T21:00');
  assert.equal(raw.status, 308);
  assert.equal(raw.headers.get('location'), origin + path + '?from_jst=2026-12-17T21%3A00&region=nagano');
  const returned = await get(origin + path + '?from_jst=' + encodeURIComponent(totals.start) + '&region=nagano');
  assert.equal(returned.status, 308);
  assert.equal(returned.headers.get('location'), raw.headers.get('location'));
  // Other spellings of an area are served without a cached copy.
  assert.equal(
    cacheable(
      '/observations/snowfall-totals',
      new URL(origin + '/observations/snowfall-totals?region=%E9%95%B7%E9%87%8E%E7%9C%8C'),
    ),
    false,
  );
  for (const [query, detail] of [
    ['?to_jst=2026-12-18T07%3A00', 'Hourly snowfall is published through 2026-12-18T06:00 JST.'],
    ['?from_jst=2026-12-17T21%3A30', 'Use a whole JST hour in YYYY-MM-DDTHH:00 format.'],
    ['?station_ids=48141&limit=3', 'Use station_ids without region or limit.'],
    ['?region=unknown', 'Unknown region'],
  ]) {
    const response = await get(origin + path + query);
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.ok((await response.text()).includes(detail), query);
  }
  for (const args of [
    { station_ids: ['48141'], limit: 3 },
    { station_ids: ['48141'], region: 'nagano' },
    { from_jst: '2026-12-17T21:30' },
    { from_jst: '2026-12-17T21:00+09:00' },
    { from_jst: '2026-12-17T12:00:00Z' },
    { from_jst: '2026-12-17T24:00:00+09:00' },
  ]) {
    const refused = await call(args);
    assert.equal(refused.isError, true, JSON.stringify(args));
    assert.equal(refused.structuredContent, undefined);
  }
  // A returned start and end pass to the next call as they are.
  assert.equal(totals.start, '2026-12-17T21:00:00+09:00');
  const again = await call({ from_jst: totals.start, to_jst: totals.end, region: '長野県', limit: 3, lang: 'en' });
  assert.deepEqual(again.structuredContent, totals);

  // The ranking pages link to the time-window snowfall for their area.
  const [national] = await formats(origin + '/en/rankings/snowfall/24h');
  assert.ok(national.includes('<a href="' + path + '">Time window</a>'));
  const [regional] = await formats(origin + '/en/regions/nagano/rankings/snowfall/24h');
  assert.ok(regional.includes('<a href="' + path + '?region=nagano">Time window</a>'));

  // The rankings overview shows the default time window beside the 24-hour ranking, with the
  // same rows as the time-window page.
  const rows = (md: string, heading: string) =>
    md
      .split('\n## ')
      .find((part) => part.startsWith(heading))
      ?.split('\n')
      .filter((line) => /^\| \d+ \|/.test(line));
  const [overview, , overviewMd] = await formats(origin + '/en/rankings');
  const [, , windowMd] = await formats(origin + path + '?limit=10');
  const shown = rows(overviewMd, 'Top 10 by time-window snowfall');
  assert.ok(shown?.length);
  assert.deepEqual(shown, rows(windowMd, 'Totals by station'));
  assert.ok(overviewMd.includes('Time window: Dec 17, 2026 21:00 JST – Dec 18, 2026 06:00 JST (9 readings)'));
  assert.ok(overviewMd.includes('Totals from Dec 17, 2026 21:00 JST to Dec 18, 2026 06:00 JST (9 readings).'));
  assert.ok(overview.includes('<a href="' + path + '">View the national time-window snowfall ranking</a>'));
  const [, japanese] = await formats(origin + '/rankings');
  assert.ok(japanese.includes('時間帯降雪量の上位10地点') && japanese.includes('24時間降雪量の上位10地点'));
  assert.ok(japanese.includes('2026年12月17日 21:00 JST から 2026年12月18日 06:00 JST までの合計です（9回）。'));
});
