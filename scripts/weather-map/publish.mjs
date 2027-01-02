// The converter only sees public grids and the previous manifest. Keep R2 credentials here.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { framePath, weatherMapIndex } from '../../apps/worker/src/weather-map/schema.ts';

const prefix = 'weather-map/v1/';
const index = prefix + 'index.json';

export async function prepare(bucket, root) {
  const prior = await bucket.get(index);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'previous.json'), prior ? await prior.text() : '{"frames":[]}', { flag: 'wx' });
}

async function upload(bucket, root, frame) {
  const data = await readFile(join(root, frame.path));
  const bytes = frame.width * frame.height * frame.fields.length * 4;
  assert.equal(gunzipSync(data, { maxOutputLength: bytes }).length, bytes, 'Incorrect grid size for ' + frame.path);
  for (let attempt = 0; ; attempt++) {
    try {
      await bucket.put(prefix + frame.path, data);
      return data.length;
    } catch (error) {
      if (attempt === 3) throw error;
      await delay(500 * 2 ** attempt);
    }
  }
}

async function prune(bucket, keep, now) {
  // Leave recent uploads alone in case another publication is in progress.
  const cutoff = now - 6 * 3600_000;
  let cursor;
  do {
    const page = await bucket.list({ prefix, cursor });
    const expired = page.objects
      .filter(
        ({ key, uploaded }) =>
          key.startsWith(prefix) &&
          !keep.has(key) &&
          uploaded.getTime() < cutoff &&
          framePath.test(key.slice(prefix.length)),
      )
      .map(({ key }) => key);
    if (expired.length) await bucket.delete(expired);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

export async function publish(bucket, root) {
  const next = weatherMapIndex.parse(JSON.parse(await readFile(join(root, 'index.json'), 'utf8')));
  const prior = await bucket.get(index);
  const old = prior && weatherMapIndex.parse(await prior.json());
  assert.ok(!old || Date.parse(old.retrievedAt) <= Date.parse(next.retrievedAt), 'Stale weather map update');
  const existing = new Map(old?.frames.map((f) => [f.path, f]));
  // Open maps still use the previous index, even if its grids are already six hours old.
  const keep = new Set(old?.frames.map((f) => prefix + f.path));
  const added = [];
  for (const frame of next.frames) {
    const key = prefix + frame.path;
    keep.add(key);
    if (existing.has(frame.path)) assert.deepEqual(frame, existing.get(frame.path), 'Published grid changed');
    else added.push(frame);
  }
  assert.ok(
    next.frames.some((frame) => frame.grid === 'surface' && frame.run < frame.time),
    'No forecast grids',
  );
  let bytes = 0;
  const pending = added.values();
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (const frame of pending) {
        const size = await upload(bucket, root, frame);
        bytes += size;
      }
    }),
  );
  const onlyIf = prior ? { etagMatches: prior.etag } : { etagDoesNotMatch: '*' };
  if (!(await bucket.put(index, JSON.stringify(next), { onlyIf }))) throw new Error('Concurrent weather map update');
  console.log('Published %d grids, %d new (%d bytes)', next.frames.length, added.length, bytes);
  await prune(bucket, keep, Date.parse(next.retrievedAt));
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
