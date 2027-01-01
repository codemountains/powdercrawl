import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { prepare, publish } from '../../scripts/weather-map/publish.mjs';

const prefix = 'weather-map/v1/';
const index = prefix + 'index.json';
const run = '2027-01-01T00:00:00Z';
const retrievedAt = '2027-01-01T07:30:00Z';
function surface(hour: string) {
  return {
    model: 'icon',
    grid: 'surface',
    run,
    time: '2027-01-01T' + hour + ':00:00Z',
    step: 1,
    width: 2,
    height: 2,
    fields: ['snow', 'u', 'v', 'precipitation'],
    path: 'icon/2027010100/20270101' + hour + '-surface.bin',
  };
}

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'weather-map-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let current = { retrievedAt: run, frames: [surface('08')] };
  const bucket = {
    get: async (key: string) => {
      assert.equal(key, index);
      return { etag: 'first', json: async () => current, text: async () => JSON.stringify(current) };
    },
    put: t.mock.fn(async (key: string, data: unknown, options?: unknown) => {
      if (key === index) current = JSON.parse(String(data));
      return { key, data, options };
    }),
    list: t.mock.fn(async () => ({ objects: [] })),
    delete: t.mock.fn(),
  };
  await prepare(bucket, root);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'previous.json'), 'utf8')), current);
  await mkdir(join(root, 'icon/2027010100'), { recursive: true });
  const next = surface('09');
  const manifest = (frames = [...current.frames, next], at = retrievedAt) =>
    writeFile(join(root, 'index.json'), JSON.stringify({ retrievedAt: at, frames }));
  await manifest();
  return { root, bucket, manifest, next };
}

test('publish only new grids, switch the manifest last, and prune only expired weather objects', async (t) => {
  const { root, bucket, next } = await setup(t);
  const bytes = gzipSync(Buffer.alloc(64));
  await writeFile(join(root, next.path), bytes);
  const expired = prefix + surface('02').path;
  const recent = prefix + surface('04').path;
  bucket.list.mock.mockImplementation(async ({ prefix: folder, cursor }) => {
    assert.equal(folder, prefix);
    if (cursor) return { objects: [{ key: expired, uploaded: new Date(run) }] };
    const objects = [index, prefix + surface('08').path, 'viirs/v1/file', prefix + 'other.bin', recent].map((key) => ({
      key,
      uploaded: new Date(key === recent ? retrievedAt : run),
    }));
    return { objects, truncated: true, cursor: 'more' };
  });
  await publish(bucket, root);
  assert.deepEqual(
    bucket.put.mock.calls.map((c) => c.arguments[0]),
    [prefix + next.path, index],
  );
  assert.deepEqual(bucket.put.mock.calls[0].arguments[1], bytes);
  assert.deepEqual(bucket.put.mock.calls[1].arguments[2], { onlyIf: { etagMatches: 'first' } });
  assert.deepEqual(
    bucket.delete.mock.calls.map((c) => c.arguments[0]),
    [[expired]],
  );
});

test('keep the previous run through a delayed switch and prune it on the following publication', async (t) => {
  const { root, bucket, manifest } = await setup(t);
  const previous = prefix + surface('08').path;
  const replacement = {
    ...surface('08'),
    run: '2027-01-01T06:00:00Z',
    path: 'icon/2027010106/2027010108-surface.bin',
  };
  await mkdir(join(root, 'icon/2027010106'));
  await writeFile(join(root, replacement.path), gzipSync(Buffer.alloc(64)));
  bucket.list.mock.mockImplementation(async () => ({ objects: [{ key: previous, uploaded: new Date(run) }] }));

  await manifest([replacement], '2027-01-01T06:05:00Z');
  await publish(bucket, root);
  assert.equal(bucket.delete.mock.callCount(), 0);

  await manifest([replacement], '2027-01-01T07:05:00Z');
  await publish(bucket, root);
  assert.equal(bucket.delete.mock.callCount(), 1);
  assert.deepEqual(bucket.delete.mock.calls[0].arguments[0], [previous]);
});

test('retain the published index on stale, changed, incomplete and concurrent updates', async (t) => {
  const { root, bucket, next, manifest } = await setup(t);
  await assert.rejects(publish(bucket, root), /ENOENT/);
  await writeFile(join(root, next.path), gzipSync(Buffer.alloc(60)));
  await assert.rejects(publish(bucket, root), /Incorrect grid size/);
  await manifest([next], '2026-12-31T21:00:00Z');
  await assert.rejects(publish(bucket, root), /Stale/);
  await manifest([{ ...surface('08'), width: 3 }]);
  await assert.rejects(publish(bucket, root), /Published grid changed/);
  await manifest([{ ...next, path: '../unrelated' }]);
  await assert.rejects(publish(bucket, root));
  assert.equal(bucket.put.mock.callCount(), 0);
  await manifest([surface('08')]);
  bucket.put.mock.mockImplementation(async () => null);
  await assert.rejects(publish(bucket, root), /Concurrent/);
  assert.equal(bucket.delete.mock.callCount(), 0);
});
