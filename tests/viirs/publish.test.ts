import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepare, publish } from '../../scripts/viirs/publish.mjs';

const index = 'viirs/v1/index.json';
function product(date: string) {
  const tiles = Object.fromEntries(
    'h26v04 h27v04 h28v04 h27v05 h28v05 h29v05 h30v05 h28v06 h29v06 h30v06 h31v06'
      .split(' ')
      .map((tile) => [tile, 'test.h5']),
  );
  return { date, retrievedAt: date + 'T23:00:00Z', tiles };
}

test('the R2 publisher leaves the current index and all objects intact on incomplete and stale updates', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'viirs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const current = product('2026-12-25');
  const bucket = {
    get: async (key: string) => {
      assert.equal(key, index);
      return Response.json({ days: [current] });
    },
    put: t.mock.fn(),
    delete: t.mock.fn(),
  };
  await prepare(bucket, root);
  const path = join(root, index);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { days: [current] });
  await writeFile(path, JSON.stringify({ days: [product('2026-12-26'), current] }));
  await assert.rejects(publish(bucket, root), /ENOENT/);
  await writeFile(path, JSON.stringify({ days: [product('2026-12-24')] }));
  await assert.rejects(publish(bucket, root), /Stale/);
  assert.equal(bucket.put.mock.callCount(), 0);
  assert.equal(bucket.delete.mock.callCount(), 0);
});

test('a repeated publication skips existing data and prunes only old satellite folders, in batches', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'viirs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const expired = 'viirs/v1/2026-12-19/';
  const paths = ['viirs/v1/2026-12-26/', expired, 'raw/', 'viirs/v1/other/'];
  let batch = 0;
  const bucket = {
    get: async () => Response.json({ days: [product('2026-12-26')] }),
    put: t.mock.fn(),
    list: async ({ prefix, delimiter }: { prefix: string; delimiter?: string }) => {
      if (delimiter) {
        assert.equal(prefix, 'viirs/v1/');
        return { delimitedPrefixes: paths };
      }
      assert.equal(prefix, expired);
      return { objects: [{ key: expired + ++batch + '.png' }], truncated: batch === 1 };
    },
    delete: t.mock.fn(),
  };
  await prepare(bucket, root);
  await publish(bucket, root);
  assert.equal(bucket.put.mock.callCount(), 0);
  assert.deepEqual(
    bucket.delete.mock.calls.map((call) => call.arguments[0]),
    [[expired + '1.png'], [expired + '2.png']],
  );
});
