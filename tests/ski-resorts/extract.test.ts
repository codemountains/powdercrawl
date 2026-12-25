import assert from 'node:assert/strict';
import test from 'node:test';
import { PbfWriter } from 'pbf';
import { extractLines, type Tile } from '../../scripts/ski-resorts/extract.ts';

type Path = [number, number][];
type Feature = { path: Path; route?: string; kind?: string; state?: string };

const line = (...path: Path): Feature => ({ path });

// Encode a small RailCL layer so that the tests also exercise MVT decoding.
function tile(x: number, features: Feature[], y = 3200): Tile {
  const writer = new PbfWriter();
  writer.writeMessage(
    3,
    (_, layer) => {
      layer.writeVarintField(15, 2);
      layer.writeStringField(1, 'RailCL');
      layer.writeVarintField(5, 4096);
      for (const key of ['vt_rtcode', 'vt_sngldbl', 'vt_railstate']) layer.writeStringField(3, key);
      for (const [i, { path, route = '索道', kind = '単線', state = '通常部' }] of features.entries()) {
        for (const text of [route, kind, state]) layer.writeMessage(4, (s, v) => v.writeStringField(1, s), text);
        layer.writeMessage(
          2,
          (_, feature) => {
            feature.writeVarintField(1, i + 1);
            feature.writePackedVarint(2, [0, 3 * i, 1, 3 * i + 1, 2, 3 * i + 2]);
            feature.writeVarintField(3, 2);
            const zigzag = (n: number) => (n << 1) ^ (n >> 31);
            const geometry = [9, zigzag(path[0][0]), zigzag(path[0][1]), 8 * (path.length - 1) + 2];
            for (let j = 1; j < path.length; j++) {
              geometry.push(zigzag(path[j][0] - path[j - 1][0]), zigzag(path[j][1] - path[j - 1][1]));
            }
            feature.writePackedVarint(4, geometry);
          },
          null,
        );
      }
    },
    null,
  );
  return { x, y, z: 13, data: writer.finish() };
}

test('filters other railways, station sections, zero-length and buffer-only features', () => {
  const input = tile(7296, [
    line([4100, 0], [4100, 70]),
    line([-40, -20], [-20, -50]),
    { ...line([512, 2048], [1024, 2048]), kind: '駅部分' },
    line([1024, 2048], [2048, 1024], [3072, 2048]),
    { ...line([3072, 2048], [3584, 2048]), route: 'JR' },
    line([10, 10], [10, 10]),
  ]);
  const lines = extractLines([input]);
  assert.equal(lines.length, 1);
  const [{ coordinates, suspended, incomplete }] = lines;
  assert.equal(incomplete, false);
  assert.equal(suspended, false);
  assert.deepEqual(
    coordinates.map(([lng]) => lng),
    [140.635986328125, 140.64697265625, 140.657958984375],
  );
  assert.ok(coordinates[1][1] > coordinates[0][1] && coordinates[0][1] > 36 && coordinates[0][1] < 37);
});

test('clips buffered and reversed fragments and combines suspension flags in either order', () => {
  const west = tile(7296, [line([4000, 100], [4176, 100])]);
  const east = tile(7297, [{ ...line([210, 100], [0, 100], [-80, 100]), state: '運休中' }]);
  const lines = extractLines([east, west]);
  assert.deepEqual(lines, extractLines([west, east, west, east]));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].coordinates.length, 3);
  assert.equal(lines[0].incomplete, false);
  assert.equal(lines[0].suspended, true);
  assert.equal(lines[0].coordinates[1][0], (360 * 7297) / 8192 - 180);
  assert.equal(extractLines([west])[0].incomplete, true);
});

test('keeps parallel lifts one grid unit apart, including on horizontal seams', () => {
  const north = tile(7296, [line([50, 4040], [50, 4140]), line([51, 4040], [51, 4140])]);
  const south = tile(7296, [line([51, -44], [51, 56]), line([50, 56], [50, -44])], 3201);
  const lines = extractLines([north, south]);
  assert.equal(lines.length, 2);
  assert.ok(lines.every((line) => !line.incomplete && new Set(line.coordinates.map(([lng]) => lng)).size === 1));
  assert.ok(lines[0].coordinates[0][0] < lines[1].coordinates[0][0]);
});

test('restores straight sections split both within a tile and at a rounded tile boundary', () => {
  const west = tile(7296, [line([3900, 100], [4000, 101]), line([4096, 100], [4000, 101])]);
  const east = tile(7297, [line([0, 101], [100, 101])]);
  const lines = extractLines([east, west]);
  assert.deepEqual(lines, extractLines([west, east]));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].coordinates.length, 4);
  assert.equal(lines[0].incomplete, false);
});

test('keeps ambiguous and distant seam endpoints apart', () => {
  const west = tile(7296, [line([4000, 100], [4096, 100]), line([4000, 200], [4096, 200])]);
  const east = tile(7297, [line([0, 99], [100, 99]), line([0, 101], [100, 101]), line([0, 202], [100, 202])]);
  const lines = extractLines([west, east]);
  assert.equal(lines.length, 5);
  assert.ok(lines.every((line) => line.incomplete));
});

test('does not infer continuity at branches, angled joins, same-side borders, or loops', () => {
  const input = tile(7296, [
    line([10, 100], [30, 100], [50, 100]),
    line([30, 100], [30, 140]),
    line([100, 100], [200, 100]),
    line([200, 100], [300, 150]),
    line([4050, 100], [4096, 150]),
    line([4096, 150], [4050, 200]),
    line([420, 100], [410, 130], [430, 120], [420, 100]),
  ]);
  const lines = extractLines([input]);
  assert.equal(lines.length, 8);
  assert.ok(lines.every((line) => line.incomplete));
  assert.equal(lines.filter((line) => line.coordinates.length === 4).length, 1);
});

test('handles absent layers and rejects mixed zoom levels', () => {
  const empty = { x: 7296, y: 3200, z: 13, data: new Uint8Array() };
  assert.deepEqual(extractLines([]), []);
  assert.deepEqual(extractLines([empty]), []);
  assert.throws(() => extractLines([empty, { ...empty, z: 16 }]), /zoom/);
});
