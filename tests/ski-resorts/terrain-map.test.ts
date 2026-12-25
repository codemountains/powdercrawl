import assert from 'node:assert/strict';
import test from 'node:test';
import { PbfWriter } from 'pbf';
import type { Position, Tile } from '../../scripts/ski-resorts/extract.ts';
import { terrainMap } from '../../scripts/ski-resorts/terrain-map.ts';

const x = 58000,
  y = 25600;
const origin = { x, y, z: 16 };
function position(u: number, v: number): Position {
  const n = 2 ** 16;
  return [
    (360 * (x + u / 4096)) / n - 180,
    (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + v / 4096)) / n))),
  ];
}

// Test real vector tile decoding, including the different extents of the two layers.
function tile(): Tile {
  const pbf = new PbfWriter();
  pbf.writeMessage(
    3,
    (_, l) => {
      l.writeStringField(1, 'Anno');
      l.writeStringField(3, 'vt_code');
      l.writeStringField(3, 'vt_text');
      for (const [i, name] of ['白銀スキー場', '白銀スキー場', '牧場', 'スキー駅', '北ゲレンデ'].entries()) {
        l.writeMessage(4, (_, value) => value.writeVarintField(5, i === 3 ? 422 : 531), null);
        l.writeMessage(4, (_, value) => value.writeStringField(1, name), null);
        l.writeMessage(
          2,
          (_, f) => {
            f.writePackedVarint(2, [0, 2 * i, 1, 2 * i + 1]);
            f.writeVarintField(3, 1);
            f.writePackedVarint(4, [9, 2 * (100 + i * 500), 1000]);
          },
          null,
        );
      }
    },
    null,
  );
  for (const name of ['BldA', 'WA']) {
    pbf.writeMessage(
      3,
      (_, l) => {
        l.writeStringField(1, name);
        l.writeVarintField(5, name === 'WA' ? 2048 : 4096);
        l.writeMessage(
          2,
          (_, f) => {
            f.writeVarintField(3, 3);
            // Exterior [100,100] to [900,900] with a [300,300] to [700,700] hole.
            const geometry = [
              9, 200, 200, 26, 1600, 0, 0, 1600, 1599, 0, 15, 9, 400, 1199, 26, 0, 800, 800, 0, 0, 799, 15,
            ];
            f.writePackedVarint(4, geometry);
          },
          null,
        );
      },
      null,
    );
  }
  return { ...origin, data: pbf.finish() };
}

test('ski labels come from land-use names, are unique in a window and ignore duplicate tiles', () => {
  const map = terrainMap([tile(), tile()]);
  assert.deepEqual(map.labels([...position(0, 1000), ...position(3000, 0)]), ['北ゲレンデ', '白銀スキー場']);
  assert.deepEqual(map.labels([...position(0, 1000), ...position(2000, 0)]), ['白銀スキー場']);
  assert.deepEqual(map.labels([...position(0, 3000), ...position(3000, 1500)]), []);
});

test('marks keep distinct positions of the same name, rounded and ordered independently of input tiles', () => {
  const west = tile();
  const east = { ...tile(), x: x + 1 };
  const window = [...position(0, 1000), ...position(4800, 0)] as const;
  const rounded = (u: number) => position(u, 500).map((v) => +v.toFixed(6));
  const expected = [
    { name: '北ゲレンデ', position: rounded(2100) },
    { name: '白銀スキー場', position: rounded(100) },
    { name: '白銀スキー場', position: rounded(600) },
    { name: '白銀スキー場', position: rounded(4196) },
    { name: '白銀スキー場', position: rounded(4696) },
  ];
  for (const tiles of [
    [west, east],
    [east, west, east],
  ]) {
    const map = terrainMap(tiles);
    assert.deepEqual(map.marks?.([...window]), expected);
    assert.deepEqual(map.marks?.([...position(700, 1000), ...position(2000, 0)]), []);
  }
});

test('terrain obstructions distinguish layer extents, holes and missing tiles', () => {
  const map = terrainMap([tile()]);
  assert.equal(map.obstruction(position(150, 150)), 'building');
  assert.equal(map.obstruction(position(150, 100)), 'building');
  assert.equal(map.obstruction(position(300, 500)), 'building');
  assert.equal(map.obstruction(position(600, 500)), 'water');
  assert.equal(map.obstruction(position(650, 650)), null);
  assert.equal(map.obstruction(position(1200, 1200)), null);
  assert.equal(map.obstruction(position(1490, 1490)), 'water');
  assert.equal(map.obstruction(position(3000, 3000)), null);
  assert.equal(map.obstruction(position(4096 + 150, 150)), null);
  assert.throws(() => terrainMap([{ ...tile(), z: 13 }]), /zoom 16/);
});
