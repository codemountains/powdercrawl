import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { runScheduled } from '../../apps/worker/src/ingest/index.ts';
import { applyMigrations } from '../support/migrations.mjs';

test('one station can be repaired within the same daily snow, rain and season release slot', async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {}',
      d1Databases: ['DB'],
      r2Buckets: ['RAW'],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  await applyMigrations(db);
  const env = { DB: db, RAW: await mf.getR2Bucket('RAW') };
  const day = Date.parse('2026-11-29T00:00:00+09:00');
  await db.prepare('UPDATE precipitation_start SET day=?').bind(day).run();
  const release = Date.parse('2026-11-30T05:00:00+09:00');
  const run = (minute: number) => runScheduled('15,25,35,45 0-4,10,16,20,22-23 * * *', release + minute * 60_000, env);
  const original = fetch;
  let corrected = false;
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (input: string | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname !== 'www.data.jma.go.jp') return original(input, init);
    const [, kind] = url.pathname.match(/\/(mxsnc|sndall|predaily|smsnd)(?:_sm)?1129\.csv$/)!;
    requests++;
    const file = (kind === 'predaily' ? '20261205' : '20261129') + '-' + kind + '.csv';
    const fixture = await readFile(new URL('../fixtures/jma/' + file, import.meta.url), 'latin1');
    // Align the rain fixture with the snow release. Damage only Hakuba's first measurement.
    const rows = fixture.replaceAll(',2026,12,05,,,', ',2026,11,29,,,').split('\r\n');
    if (!corrected && kind !== 'sndall') {
      const index = rows.findIndex((row) => row.startsWith('48141,'));
      const cells = rows[index].split(',');
      cells[9] = 'bad-' + kind;
      rows[index] = cells.join(',');
    }
    return new Response(Buffer.from(rows.join('\r\n'), 'latin1'));
  });

  const snow = (id: string) =>
    db
      .prepare('SELECT snow_depth_max, snowfall_24h_max FROM daily_observations WHERE station_id=? AND day=?')
      .bind(id, day)
      .first();
  const rain = (id: string) =>
    db
      .prepare(`SELECT json_extract(readings, '$."' || ?1 || '"[0]') AS value
    FROM daily_precipitation WHERE station_group=substr(?1,1,2) AND day=?2`)
      .bind(id, day)
      .first('value');
  const season = (id: string) =>
    db.prepare('SELECT snowfall, state FROM season_readings WHERE station_id=?').bind(id).first();
  const openIssues = async () =>
    (
      await db
        .prepare(`SELECT dataset, partial,
    json_extract(details, '$[0].stationId') AS station,
    json_extract(details, '$[0].raw') AS raw
    FROM jma_issues WHERE target=? AND resolved_at IS NULL ORDER BY dataset`)
        .bind(day)
        .all()
    ).results;
  await run(15);
  assert.deepEqual(await snow('11016'), { snow_depth_max: 3, snowfall_24h_max: 3 });
  assert.deepEqual(await snow('48141'), { snow_depth_max: null, snowfall_24h_max: 1 });
  assert.equal(await rain('11001'), 0.5);
  assert.equal(await rain('48141'), null);
  assert.deepEqual(await season('11016'), { snowfall: 45, state: 'observed' });
  assert.deepEqual(await season('48141'), { snowfall: null, state: 'missing' });
  const expected = [
    { dataset: 'daily', partial: 1, station: '48141', raw: 'bad-mxsnc' },
    { dataset: 'predaily', partial: 1, station: '48141', raw: 'bad-predaily' },
    { dataset: 'season', partial: 1, station: '48141', raw: 'bad-smsnd' },
  ];
  assert.deepEqual(await openIssues(), expected);

  // An unchanged retry must not suppress a later correction in the same slot.
  await run(25);
  assert.deepEqual(await openIssues(), expected);
  corrected = true;
  await run(35);
  assert.deepEqual(await openIssues(), []);
  assert.deepEqual(await snow('48141'), { snow_depth_max: 1, snowfall_24h_max: 1 });
  assert.equal(await rain('48141'), 1.5);
  assert.deepEqual(await season('48141'), { snowfall: 68, state: 'observed' });
  const resolved = await db
    .prepare(`SELECT DISTINCT json_extract(details, '$[0].raw') AS raw
    FROM jma_issues WHERE target=? AND resolved_at IS NOT NULL ORDER BY raw`)
    .bind(day)
    .all();
  assert.deepEqual(
    resolved.results,
    expected.map(({ raw }) => ({ raw })),
  );
  const afterRepair = requests;
  await run(45);
  assert.equal(requests, afterRepair);
});
