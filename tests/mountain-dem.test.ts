import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { PNG } from 'pngjs';
import { sampleDem } from '../scripts/mountains/dem.ts';
import { demUrl } from '../scripts/ski-resorts/gsi.ts';

const file = '14-14505-6469.png';
const pixel = 360 / (2 ** 14 * 256);
const point = (dx: number) => ({
  mountain_id: `mountain-${100000 + dx}`,
  longitude: 138.7274 + dx * pixel,
  latitude: 35.3606,
});

async function cache(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'mountain-dem-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function tile() {
  const image = new PNG({ width: 256, height: 256 });
  // Point zero projects to (163, 150). Its eastern neighbors are sea level and no data.
  for (const [i, value] of [175655, 0, 0x800000].entries()) {
    const offset = (150 * 256 + 163 + i) * 4;
    image.data.writeUIntBE(value, offset, 3);
    image.data[offset + 3] = 255;
  }
  return PNG.sync.write(image);
}

test('mountain sampling reads each tile once, preserves point order and caches 404s separately from sea level', async (t) => {
  const dir = await cache(t);
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url);
    return requests.length === 1 ? new Response(Uint8Array.from(tile())) : new Response(null, { status: 404 });
  });
  const points = [point(0), point(256), point(1), point(2)];
  const expected = points.map((p, i) => ({ ...p, elevation_m: [1757, null, 0, null][i] }));
  assert.deepEqual(await sampleDem(points, dir), expected);
  assert.deepEqual(await sampleDem(points, dir), expected);
  assert.deepEqual(requests, [`${demUrl}/14505/6469.png`, `${demUrl}/14506/6469.png`]);
  assert.deepEqual((await readdir(dir)).sort(), [file, '14-14506-6469.png.404']);
});

test('a failed request leaves previous tiles available for replay and retries throttling', async (t) => {
  const dir = await cache(t);
  const statuses = [200, 403, 429, 404];
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url);
    const status = statuses.shift();
    return new Response(status === 200 ? Uint8Array.from(tile()) : null, { status });
  });
  const points = [point(0), point(256)];
  await assert.rejects(sampleDem(points, dir), /14506\/6469: HTTP 403/);
  assert.deepEqual(await readdir(dir), [file]);
  const samples = await sampleDem(points, dir);
  assert.deepEqual(
    samples.map((p) => p.elevation_m),
    [1757, null],
  );
  assert.deepEqual(requests.slice(1), Array(3).fill(`${demUrl}/14506/6469.png`));
});

test('invalid DEM dimensions, excessive responses and corrupt cache entries stop sampling', async (t) => {
  const dir = await cache(t);
  const wrongSize = PNG.sync.write(new PNG({ width: 256, height: 1 }));
  const bodies = [Uint8Array.from(wrongSize), new Uint8Array(1024 * 1024 + 1)];
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(bodies.shift()));
  const sample = () => sampleDem([point(0)], dir);
  await assert.rejects(sample(), /Invalid DEM tile size/);
  await assert.rejects(sample(), /Oversized DEM tile/);
  assert.deepEqual(await readdir(dir), []);
  const corrupt = tile();
  corrupt[corrupt.length - 1] ^= 1;
  await writeFile(join(dir, file), corrupt);
  await assert.rejects(sample(), /Corrupt DEM tile/);
  await writeFile(join(dir, file + '.404'), '');
  await assert.rejects(sample(), /Invalid DEM cache/);
  assert.equal(fetch.mock.callCount(), 2);
});
