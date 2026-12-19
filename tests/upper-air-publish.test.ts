import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { sha256Hex } from '@powdercrawl/snow-data/digest';
import { decodeUpperAir } from '@powdercrawl/snow-data/jma/upper-air';
import { SnowData } from '@powdercrawl/snow-data/query';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { emptyUsage } from '../apps/worker/src/ingest/shared/usage';
import { publish, Quarantine, rawPrefix } from '../apps/worker/src/ingest/upper-air/publish';
import { applyMigrations } from './support/migrations.mjs';

const fixture = (name: string) => readFileSync(new URL('./fixtures/jma/upper-air/' + name + '.bufr', import.meta.url));

async function setup(t: TestContext) {
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {}',
      d1Databases: ['DB'],
      r2Buckets: ['RAW'],
    }),
  );
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database('DB');
  const raw = await runtime.getR2Bucket('RAW');
  await applyMigrations(db);
  const logs = t.mock.method(console, 'log', () => {});
  const current = () => db.prepare('SELECT report_id FROM upper_air_current').first('report_id');
  let id = 0;
  async function send(type: 'IUKC' | 'IUSC', bbb = '', sequence = 0, change = 0) {
    const original = fixture(type + '61');
    original[21 + 16] = sequence;
    original[176] ^= change; // Change a surface reading without changing the radiosonde identity.
    const bytes = bbb
      ? Buffer.concat([original.subarray(0, 18), Buffer.from(' ' + bbb), original.subarray(18)])
      : original;
    return submit(bytes);
  }
  async function submit(bytes: Buffer) {
    const { referenceAt, wmoId, bulletin, bbb } = decodeUpperAir(bytes);
    const sha256 = await sha256Hex(bytes);
    const rawKey = rawPrefix(referenceAt) + bulletin + '/' + sha256 + '.bufr';
    await raw.put(rawKey, bytes);
    const job = {
      id: ++id,
      bbb,
      sha256,
      rawKey,
      cache: 'jp' as const,
      attempts: 0,
      wmoId,
      bulletin,
      referenceAt,
      modifiedAt: referenceAt,
      detectedAt: referenceAt,
      etag: '"cafe"',
      size: bytes.length,
      sourceUrl: 'https://example.org/' + rawKey,
    };
    const usage = emptyUsage();
    await publish({ DB: db, RAW: raw }, job, usage, false);
    return usage.published === true;
  }
  return { db, send, submit, current, lastLog: () => JSON.parse(logs.mock.calls.at(-1)!.arguments[0]) };
}

for (const [newer, older, otherSeries] of [
  ['CCB', 'CCA', 'AAB'],
  ['AAB', 'AAA', 'CCB'],
]) {
  test(`${newer} keeps the original body and prevents a late ${older} from replacing it`, async (t) => {
    const { db, send, current } = await setup(t);
    await send('IUSC');
    // Only the GTS heading changes. The earlier revision with a different
    // BUFR body arrives after the bulletin that restored the original.
    const advanced = await send('IUSC', newer);
    const selected = await current();
    const rolledBack = await send('IUSC', older, 0, 1);
    assert.deepEqual([advanced, rolledBack], [true, false]);
    assert.equal(await send('IUSC', newer), false);
    assert.equal(await send('IUSC', 'RRA'), false);
    assert.equal(await send('IUSC', otherSeries), false);
    assert.equal(await current(), selected);
    assert.equal(
      await db.prepare('SELECT bbb FROM upper_air_reports WHERE report_id=?').bind(selected).first('bbb'),
      newer,
    );
  });
}

test('amendments advance within their own series and cannot undo a newer revision', async (t) => {
  const { send, current, lastLog } = await setup(t);
  await send('IUSC');
  assert.equal(await send('IUSC', 'AAA', 0, 1), true);
  assert.equal(lastLog().correction, true);
  assert.equal(await send('IUSC', 'AAB', 0, 2), true);
  const chosen = await current();
  assert.equal(await send('IUSC', 'AAA', 0, 1), false);
  await assert.rejects(send('IUSC', 'AAA', 1, 1), Quarantine);
  await assert.rejects(send('IUSC', 'AAB', 0, 3), Quarantine);
  await assert.rejects(send('IUSC', 'CCA', 0, 4), Quarantine);
  assert.equal(await current(), chosen);
});

test('a corrected completion supersedes an ordinary interim report even when the first completion was lost', async (t) => {
  const { send, current } = await setup(t);
  await send('IUKC');
  assert.equal(await send('IUSC', 'CCA', 1), true);
  const completion = await current();
  assert.equal(await send('IUKC'), false);
  await assert.rejects(send('IUKC', 'CCA', 1), Quarantine);
  await assert.rejects(send('IUSC', 'AAA', 1, 1), Quarantine);
  assert.equal(await current(), completion);
});

test('a late corrected interim report cannot roll back a completion', async (t) => {
  const { send, current } = await setup(t);
  await send('IUKC', 'AAA', 0, 1);
  await assert.rejects(send('IUSC', 'CCA', 1), Quarantine);
  assert.equal(await send('IUSC'), true);
  const completion = await current();
  assert.equal(await send('IUKC', 'CCA', 1), false);
  assert.equal(await send('IUKC', '', 1), false);
  assert.equal(await current(), completion);
});

test('Shionomisaki selects the second completed launch in all six arrival orders', async (t) => {
  const { db, submit, current } = await setup(t);
  // Index by priority: either completion outranks the second launch's interim.
  const files = ['IUKC68-2', 'IUSC68-1', 'IUSC68-2'].map(fixture);
  const ids = await Promise.all(files.map((bytes) => sha256Hex(bytes)));
  for (const order of [
    [1, 0, 2],
    [1, 2, 0],
    [0, 1, 2],
    [0, 2, 1],
    [2, 1, 0],
    [2, 0, 1],
  ]) {
    await db.prepare('DELETE FROM upper_air_current').run();
    let best = -1;
    for (const i of order) {
      assert.equal(await submit(files[i]), i > best);
      best = Math.max(best, i);
      assert.equal(await current(), ids[best]);
    }
  }
  const query = new SnowData(db, 'https://example.org', 'ja', Date.parse('2026-12-16T03:00Z'));
  const snapshot = await query.upperAirObservations();
  const site = snapshot.stations.find((s) => s.wmoStationId === '47778')!;
  assert.equal(site.launchAt, '2026-12-16T09:43:39+09:00');
  assert.equal(site.source?.sha256, ids[2]);
  assert.deepEqual(
    site.levels.map((l) => [l.pressureHpa, l.temperatureC, l.geopotentialHeightGpm, l.windDirectionDeg, l.windSpeedMs]),
    [
      [850, 7.2, 1543, 280, 10.2],
      [700, -1.9, 3115, 222, 16.4],
      [500, -15.7, 5730, 275, 36.4],
    ],
  );
});

test('revision markers are local to one launch and cannot undo a relaunch', async (t) => {
  const { submit, current } = await setup(t);
  const first = fixture('IUSC68-1');
  first[21 + 16] = 3;
  assert.equal(await submit(first), true);
  assert.equal(await submit(fixture('IUSC68-2')), true);
  const revised = fixture('IUSC68-2');
  revised[21 + 16] = 1;
  assert.equal(await submit(revised), true);
  first[21 + 16] = 4;
  assert.equal(await submit(first), false);
  assert.equal(await current(), await sha256Hex(revised));
});

test('missing release numbers and inconsistent launch identities cannot change a publication', async (t) => {
  const { submit, current } = await setup(t);
  const first = fixture('IUSC68-1');
  await submit(first);
  const missing = fixture('IUSC68-2');
  // The three-bit release number straddles two octets at bit 174 of Section 4.
  missing[87] |= 3;
  missing[88] |= 128;
  await assert.rejects(submit(missing), /missing radiosonde release number/);
  const noTime = fixture('IUSC68-2');
  noTime[137] |= 63;
  await assert.rejects(submit(noTime), /release order/);
  const earlier = fixture('IUSC68-2');
  first.copy(earlier, 133, 133, 138);
  earlier[137]--;
  await assert.rejects(submit(earlier), /release order/);
  const duplicateSerial = fixture('IUSC68-2');
  first.copy(duplicateSerial, 66, 66, 86);
  await assert.rejects(submit(duplicateSerial), /identity/);
  const duplicateAscension = fixture('IUSC68-2');
  duplicateAscension[87] ^= 4;
  await assert.rejects(submit(duplicateAscension), /identity/);
  const inconsistent = Buffer.from(first);
  inconsistent[21 + 16] = 1;
  inconsistent[137]++;
  await assert.rejects(submit(inconsistent), /launch times/);
  assert.equal(await current(), await sha256Hex(first));
});
