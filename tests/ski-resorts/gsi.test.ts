import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { PNG } from 'pngjs';
import {
  type Bounds,
  checksum,
  demUrl,
  elevation,
  GsiArchive,
  loadSnapshot,
  mapUrl,
  project,
  type Snapshot,
} from '../../scripts/ski-resorts/gsi.ts';

const boxes: Bounds[] = [[138.72, 35.36, 138.73, 35.37]];
const dem = '14-14505-6469.png';

async function fixture(t: TestContext, tiles: Record<string, Buffer>) {
  const dir = await mkdtemp(join(tmpdir(), 'ski-gsi-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const snapshot: Snapshot = {
    map: mapUrl,
    dem: demUrl,
    etag: '"fixture"',
    fetched: '2026-01-01T00:00:00Z',
    coverage: checksum(JSON.stringify(boxes)),
    national: false,
    files: [],
  };
  for (const [file, data] of Object.entries(tiles)) {
    await writeFile(join(dir, file), data);
    snapshot.files.push({ file, sha256: checksum(data) });
  }
  await writeFile(join(dir, 'snapshot.json'), JSON.stringify(snapshot));
  return dir;
}

test('Web Mercator uses longitude first and counts XYZ rows from the north', () => {
  assert.deepEqual(project([0, 0], 14), [8192, 8192]);
  assert.deepEqual(project([138.7274, 35.3606], 13).map(Math.floor), [7252, 3234]);
  assert.deepEqual(project([138.7274, 35.3606], 16).map(Math.floor), [58022, 25878]);
});

test('a snapshot separates the two map zooms and decodes signed DEM centimetres at the requested pixel', async (t) => {
  const image = new PNG({ width: 256, height: 256 });
  // Pixel (163, 150) and its eastern neighbors: +1234.56 m, -3.78 m, sea level, no data.
  const offset = (150 * 256 + 163) * 4;
  for (const [i, rgb] of [123456, 0x1000000 - 378, 0, 0x800000].entries()) {
    image.data.writeUIntBE(rgb, offset + i * 4, 3);
    image.data[offset + i * 4 + 3] = 255;
  }
  const dir = await fixture(t, {
    '13-7252-3234.pbf': Buffer.from([1]),
    '16-58022-25878.pbf': Buffer.from([2]),
    [dem]: PNG.sync.write(image),
  });
  const { overview, detail, images } = await loadSnapshot(dir, boxes);
  assert.deepEqual(overview, [{ z: 13, x: 7252, y: 3234, data: Buffer.from([1]) }]);
  assert.deepEqual(detail, [{ z: 16, x: 58022, y: 25878, data: Buffer.from([2]) }]);
  const pixel = 360 / (2 ** 14 * 256);
  const sample = (i: number) => elevation([138.7274 + i * pixel, 35.3606], images);
  assert.deepEqual([sample(0), sample(1), sample(2), sample(3)], [1235, -4, 0, null]);
  assert.equal(sample(256), null);
});

test('snapshots reject changed coverage, corrupt bytes and missing tiles', async (t) => {
  const file = '13-7252-3234.pbf';
  const dir = await fixture(t, { [file]: Buffer.from([1]) });
  await assert.rejects(loadSnapshot(dir, []), /Coverage changed/);
  await writeFile(join(dir, file), Buffer.from([2]));
  await assert.rejects(loadSnapshot(dir, boxes), /Corrupt tile/);
  await rm(join(dir, file));
  await assert.rejects(loadSnapshot(dir, boxes), { code: 'ENOENT' });
});

test('snapshots check tile names and DEM dimensions even when the checksum is valid', async (t) => {
  const badName = await fixture(t, { 'unexpected.pbf': Buffer.from([1]) });
  await assert.rejects(loadSnapshot(badName, boxes), /Unexpected tile name/);
  const dir = await fixture(t, { [dem]: PNG.sync.write(new PNG({ width: 256, height: 1 })) });
  await assert.rejects(loadSnapshot(dir, boxes), /Invalid DEM tile size/);
});

test('archive reads reuse a cached page and refuse a second page from a different revision', async (t) => {
  const size = 1024 * 1024;
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, mapUrl);
    const headers = new Headers(init.headers);
    const start = headers.has('If-Match') ? size : 0;
    if (start) assert.equal(headers.get('If-Match'), '"v1"');
    assert.equal(headers.get('Range'), `bytes=${start}-${start + size - 1}`);
    return new Response(new Uint8Array(size), {
      status: 206,
      headers: {
        ETag: start ? '"v2"' : '"v1"',
        'Content-Range': `bytes ${start}-${start + size - 1}/${2 * size}`,
      },
    });
  });
  const archive = new GsiArchive();
  assert.equal((await archive.getBytes(0, 5)).etag, '"v1"');
  await archive.getBytes(5, 2);
  assert.equal(fetch.mock.callCount(), 1);
  await assert.rejects(archive.getBytes(size - 1, 2), /changed GSI range/);
  assert.equal(fetch.mock.callCount(), 2);
});
