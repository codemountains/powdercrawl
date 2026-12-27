// Use the existing GitHub environment and Wrangler bindings. The Python job
// has Earthdata access but never receives Cloudflare credentials.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const prefix = 'viirs/v1/';
const index = prefix + 'index.json';
const datePattern = /^\d{4}-\d\d-\d\d$/;

export async function prepare(bucket, root) {
  const prior = await bucket.get(index);
  await mkdir(join(root, prefix), { recursive: true });
  await writeFile(join(root, index), prior ? await prior.text() : '{"days":[]}', { flag: 'wx' });
}

// Enumerate every expected tile, so a missing file aborts publication.
function* pngFiles() {
  for (let z = 2; z <= 9; z++) {
    const n = 2 ** z;
    const column = (lon) => Math.floor((n * (lon + 180)) / 360);
    const row = (lat) => Math.floor((n * (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI)) / 2);
    for (let x = column(122); x <= column(154); x++) {
      for (let y = row(46); y <= row(20); y++) yield z + '/' + x + '/' + y + '.png';
    }
  }
}

async function upload(bucket, root, day) {
  const path = prefix + day.date + '/';
  async function put(name, size) {
    const key = path + name;
    const bytes = await readFile(join(root, key));
    if (!bytes.length || (size && bytes.length !== size)) throw new Error('Unexpected size of ' + key);
    for (let attempt = 0; ; attempt++) {
      try {
        await bucket.put(key, bytes);
        return;
      } catch (error) {
        if (attempt === 3) throw error;
        await delay(500 * 2 ** attempt);
      }
    }
  }
  // Bound memory while copying the large native grids. Smaller PNGs can overlap.
  for (const tile of Object.keys(day.tiles)) await put(tile + '.bin', 3000 * 3000 * 2);
  const tiles = pngFiles();
  await Promise.all(
    Array.from({ length: 10 }, async () => {
      for (const name of tiles) await put(name);
    }),
  );

  // Verify the same range and PNG bytes checked against the HDF at conversion time.
  const offset = (973 * 3000 + 116) * 2;
  for (const [name, range] of [
    ['h29v05.bin', { offset, length: 2 }],
    ['9/451/199.png', undefined],
  ]) {
    const key = path + name;
    const original = await readFile(join(root, key));
    const stored = await bucket.get(key, range ? { range } : {});
    assert.ok(stored, 'Missing ' + key);
    assert.deepEqual(Buffer.from(await stored.arrayBuffer()), range ? original.subarray(offset, offset + 2) : original);
  }
}

async function prune(bucket, days) {
  const keep = new Set(days.map((day) => prefix + day.date + '/'));
  const folders = await bucket.list({ prefix, delimiter: '/' });
  for (const folder of folders.delimitedPrefixes) {
    if (keep.has(folder) || !folder.startsWith(prefix) || !datePattern.test(folder.slice(prefix.length, -1))) continue;
    // Restart the listing after each deletion. Never scan or modify raw ingestion files.
    for (;;) {
      const batch = await bucket.list({ prefix: folder });
      if (batch.objects.length) await bucket.delete(batch.objects.map((obj) => obj.key));
      if (!batch.truncated) break;
    }
  }
}

export async function publish(bucket, root) {
  const { days } = JSON.parse(await readFile(join(root, index), 'utf8'));
  assert.ok(days.length > 0 && days.length <= 7);
  for (const [i, day] of days.entries()) {
    assert.ok(datePattern.test(day.date) && (!i || days[i - 1].date > day.date));
    const names = Object.keys(day.tiles);
    assert.ok(names.length === 11 && names.every((name) => /^h\d\dv\d\d$/.test(name)));
  }
  const prior = await bucket.get(index);
  const existing = prior ? (await prior.json()).days : [];
  const wanted = days.map((item) => item.date);
  const available = new Set([...wanted, ...existing.map((item) => item.date)]);
  assert.deepEqual(wanted, [...available].sort().reverse().slice(0, 7), 'Stale VIIRS update');
  const newDays = days.filter((day) => !existing.some((item) => item.date === day.date));
  for (const day of newDays) {
    await upload(bucket, root, day);
    console.log('Verified ' + day.date);
  }
  if (newDays.length) {
    const onlyIf = prior ? { etagMatches: prior.etag } : { etagDoesNotMatch: '*' };
    if (!(await bucket.put(index, JSON.stringify({ days }), { onlyIf }))) throw new Error('Concurrent VIIRS update');
  }
  await prune(bucket, days);
}

if (import.meta.main) {
  const [, , action, root] = process.argv;
  if (!root || !['prepare', 'publish'].includes(action))
    throw new Error('Expected prepare|publish and output directory');
  const { openRemotePlatform } = await import('../backfill/platform.mjs');
  const platform = await openRemotePlatform(process.env.TARGET);
  try {
    await (action === 'prepare' ? prepare : publish)(platform.env.RAW, root);
  } finally {
    await platform.dispose();
  }
}
