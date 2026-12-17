import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { sha256Hex } from '@powdercrawl/snow-data/digest';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { emptyUsage } from '../apps/worker/src/ingest/shared/usage';
import { publish, Quarantine } from '../apps/worker/src/ingest/upper-air/publish';
import { applyMigrations } from './support/migrations.mjs';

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
    // Vary the serial number independently of the revision fields in the real Sapporo reports.
    const original = readFileSync(new URL('./fixtures/jma/upper-air/' + type + '61.bufr', import.meta.url));
    original[21 + 16] = sequence;
    original[66] ^= change;
    const bytes = bbb
      ? Buffer.concat([original.subarray(0, 18), Buffer.from(' ' + bbb), original.subarray(18)])
      : original;
    const sha256 = await sha256Hex(bytes);
    const rawKey = sha256 + '.bufr';
    await raw.put(rawKey, bytes);
    const referenceAt = Date.parse('2026-12-17T00:00Z');
    const job = {
      id: ++id,
      bbb,
      sha256,
      rawKey,
      cache: 'jp' as const,
      attempts: 0,
      wmoId: '47412',
      bulletin: type + '61RJTD',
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
  return { db, send, current, lastLog: () => JSON.parse(logs.mock.calls.at(-1)!.arguments[0]) };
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
