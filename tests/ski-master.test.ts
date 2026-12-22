import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { stringify } from 'csv-stringify/sync';
import { type Catalog, pointId, type Resort, readCatalog } from '../scripts/ski-resorts/catalog.ts';
import { boundaryChecks, extractMaster, masterFiles, relief, validateMaster } from '../scripts/ski-resorts/master.ts';
import type { Position } from '../scripts/ski-resorts/match.ts';
import type { Observation } from '../scripts/ski-resorts/survey.ts';
import type { TerrainMap } from '../scripts/ski-resorts/terrain-map.ts';

const id = 'ski-000001';
const resort: Resort = {
  resort_id: id,
  source_id: 'operator',
  name_ja: '雪山スキー場',
  name_en: '',
  prefecture_code: '01',
  municipality_code: '01100',
  status: 'unverified',
  selection: 'pending',
  west: 140,
  south: 42,
  east: 140.01,
  north: 42.01,
  upper_m: null,
  base_m: null,
};
const other = { ...resort, resort_id: 'ski-000002', name_ja: '隣山スキー場', west: 141, east: 141.01 };
const evidence = 'https://example.com/map';
function catalog(...resorts: Resort[]): Catalog {
  return {
    resorts,
    sources: [{ source_id: 'operator', url: evidence, verified_at: '2026-01-01' }],
    lifts: [],
    links: [],
    overrides: [],
    areas: [],
    published: [],
  };
}
const lift: Observation = {
  id: 'obs-1',
  resorts: [id],
  coordinates: [
    [140.005, 42.002],
    [140.005, 42.007],
  ],
  start_m: 500,
  end_m: 600,
};
const sample = ([, lat]: Position) => Math.round(500 + (lat - 42.002) * 20000);
const context: TerrainMap = { labels: () => [], obstruction: () => null };
const top = [140.005, 42.007, 600];
const base = [140.005, 42.002, 500];

function publish(data: Catalog) {
  for (const end of ['upper', 'base'] as const)
    data.published.push({
      point_id: pointId(other.resort_id, end),
      resort_id: other.resort_id,
      area_id: '',
      name_ja: other.name_ja,
      end,
      longitude: 141.005,
      latitude: end === 'upper' ? 42.009 : 42.001,
      elevation_m: end === 'upper' ? 999 : 555,
      lift_id: '',
      source_id: 'operator',
      verified_at: '2026-01-01',
    });
}

test('the master retains published points, estimates lift terminals and queues only unresolved boundaries', () => {
  const data = catalog(
    resort,
    { ...other, status: 'active', selection: 'manual' },
    { ...other, resort_id: 'ski-000003', status: 'retired' },
    { ...other, resort_id: 'ski-000004' },
  );
  publish(data);
  const result = extractMaster(data, [lift], context, 'v1');
  const { records, review } = masterFiles(data, result, sample, context);
  assert.deepEqual(
    records.map((r) => [r.status, r.method, r.point_count]),
    [
      ['estimated', 'terminals', 2],
      ['verified', 'published', 2],
      ['excluded', 'inactive', 0],
      ['needs_review', 'pending', 0],
    ],
  );
  assert.deepEqual(result.decisions.get(id)?.points, [top, base]);
  assert.deepEqual(result.decisions.get(other.resort_id)?.points, [
    [141.005, 42.009, 999],
    [141.005, 42.001, 555],
  ]);
  assert.deepEqual(
    review.resorts.map((r) => r.id),
    ['ski-000004'],
  );
});

test('adding registered ski lift terminals preserves published points but marks the combined set as estimated', () => {
  const data = catalog({ ...other, status: 'active', selection: 'manual' });
  publish(data);
  const lift_id = 'lift-000001';
  data.links.push({ lift_id, resort_id: other.resort_id, area_id: '', role: 'ski', source_id: 'operator' });
  data.lifts.push({
    type: 'Feature',
    id: lift_id,
    geometry: {
      type: 'LineString',
      coordinates: [
        [141.002, 42.003],
        [141.003, 42.007],
      ],
    },
    properties: { status: 'active', start_m: 620, end_m: 910, version: 'v1', successors: [], name_ja: '' },
  });
  const result = extractMaster(data, [], context, 'v1');
  assert.deepEqual(result.decisions.get(other.resort_id), {
    status: 'estimated',
    method: 'registered',
    points: [
      [141.005, 42.009, 999],
      [141.003, 42.007, 910],
      [141.002, 42.003, 620],
      [141.005, 42.001, 555],
    ],
  });
  assert.equal(masterFiles(data, result, sample, context).records[0].point_count, 4);
});

test('a suspended facility and lift remain eligible, and marks are review hints only', () => {
  const data = catalog({ ...resort, status: 'suspended' });
  const estimated = extractMaster(data, [{ ...lift, suspended: true }], context, 'v1');
  assert.equal(estimated.decisions.get(id)?.status, 'estimated');
  assert.equal(estimated.review.resorts.length, 0);
  const marks = [{ name: resort.name_ja, position: lift.coordinates[0] }];
  const uncertain = extractMaster(data, [], { ...context, marks: () => marks }, 'v1');
  assert.equal(uncertain.decisions.get(id)?.status, 'needs_review');
  assert.deepEqual(uncertain.review.resorts[0].marks, marks);
  assert.deepEqual(uncertain.review.resorts[0].points, []);
});

test('only complete lines wholly inside the facility contribute terminals, including stations in buildings', () => {
  const data = catalog(resort);
  const invalid: Observation[] = [
    { ...lift, incomplete: true },
    { ...lift, end_m: null },
    { ...lift, end_m: 500 },
    { ...lift, coordinates: [lift.coordinates[0], [140.011, 42.005], lift.coordinates[1]] },
  ];
  for (const route of invalid) {
    const extraction = extractMaster(data, [route], context, 'v1');
    assert.equal(extraction.decisions.get(id)?.status, 'needs_review');
    assert.deepEqual(extraction.review.resorts[0].points, []);
  }
  const decision = (obstruction: TerrainMap['obstruction']) =>
    extractMaster(data, [lift], { ...context, obstruction }, 'v1').decisions.get(id);
  assert.deepEqual(decision(() => 'building')?.points, [top, base]);
  assert.deepEqual(decision(([, lat]) => (lat > 42.005 ? 'water' : null))?.points, [base]);
  assert.equal(decision(() => 'water')?.status, 'needs_review');
});

test('overlapping windows exclude a shared line and only the shared end of a crossing line', () => {
  const shared = { ...lift, resorts: [id, other.resort_id] };
  const overlap = (south: number) =>
    extractMaster(catalog(resort, { ...other, west: 140.004, east: 140.006, south }), [shared], context, 'v1');
  const both = overlap(42);
  assert.equal(both.review.resorts.length, 2);
  assert.ok(both.review.resorts.every((r) => !r.points.length));
  const partial = overlap(42.005);
  assert.deepEqual(partial.decisions.get(id)?.points, [base]);
  assert.deepEqual(
    partial.review.resorts.map((r) => r.id),
    [other.resort_id],
  );
});

test('disconnected groups require review even when all four terminals fall inside the same window', () => {
  const data = catalog({ ...resort, east: 140.03 });
  const remote: Observation = {
    ...lift,
    id: 'obs-2',
    coordinates: [
      [140.02, 42.002],
      [140.02, 42.007],
    ],
  };
  const result = extractMaster(data, [lift, remote], context, 'v1');
  assert.equal(result.decisions.get(id)?.status, 'needs_review');
  assert.equal(result.review.resorts[0].points.length, 4);
});

test('terminal elevation checks allow 30 m of tolerance and require half the known vertical range', () => {
  const extraction = (upper_m: number | null, base_m: number | null) =>
    extractMaster(catalog({ ...resort, upper_m, base_m }), [lift], context, 'v1');
  assert.deepEqual(extraction(570, 530).decisions.get(id)?.points, [top, base]);
  assert.deepEqual(extraction(569, null).decisions.get(id)?.points, [base]);
  assert.deepEqual(extraction(null, 531).decisions.get(id)?.points, [top]);
  assert.deepEqual(extraction(700, 500).decisions.get(id)?.points, [top, base]);
  const short = extraction(701, 500);
  assert.equal(short.decisions.get(id)?.status, 'needs_review');
  assert.deepEqual(short.decisions.get(id)?.points, []);
  assert.deepEqual(short.review.resorts[0].points, [top, base]);
});

test('a warning keeps proposed points out of the master and explicit checks also hide suggestions', () => {
  const data = catalog({ ...resort, name_ja: '雪山ロープウェイ' });
  const extraction = extractMaster(data, [lift], context, 'v1');
  const { records, review } = masterFiles(data, extraction, sample, context);
  assert.equal(records[0].point_count, 0);
  assert.deepEqual(review.resorts[0].points, [top, base]);
  const forced = extractMaster(catalog(resort), [lift], context, 'v1', new Map([[id, '確認が必要']]));
  assert.equal(forced.review.resorts[0].reason, '確認が必要');
  assert.deepEqual(forced.review.resorts[0].points, []);
  const access = catalog(resort);
  access.links.push({ resort_id: id, area_id: '', lift_id: 'lift-000001', role: 'access', source_id: 'operator' });
  assert.deepEqual(extractMaster(access, [lift], context, 'v1').review.resorts[0].points, []);
});

const locations: Position[] = [
  [140.004, 42.006],
  [140.006, 42.003],
  [140.004, 42.0059],
  [140.009, 42.008],
];

function batch(routes: Observation[] = [], all = false) {
  const data = catalog(resort, other);
  const extraction = extractMaster(data, routes, context, 'v1', new Map(), all);
  const { version, columns } = extraction.review;
  const points = (count: number) => [
    version,
    id,
    resort.name_ja,
    '確定',
    ...locations.flatMap((p, i) => (i < count ? p.map(String) : ['', ''])),
    evidence,
    '確認,完了\n追記',
  ];
  const exclude = [
    version,
    other.resort_id,
    other.name_ja,
    '対象外',
    ...Array<string>(8).fill(''),
    evidence,
    '営業終了',
  ];
  const csv = (...rows: string[][]) => stringify([columns, ...rows], { bom: true, record_delimiter: '\r\n' });
  const run = (answers?: string, previous?: string) =>
    masterFiles(data, extraction, sample, context, previous, answers);
  return { data, extraction, points, accept: points(2), exclude, csv, run };
}

test('one to four hand-picked points, even close together, are sorted by sampled elevation', () => {
  const { data, extraction, points, csv } = batch();
  for (const count of [1, 2, 3, 4]) {
    const result = masterFiles(
      data,
      extraction,
      sample,
      { ...context, obstruction: () => 'building' },
      undefined,
      csv(points(count)),
    );
    const record: Record<string, unknown> = result.records[0];
    assert.equal(record.point_count, count);
    const expected = locations.slice(0, count).sort((a, b) => sample(b) - sample(a));
    for (const [i, p] of expected.entries()) {
      const key = 'point_' + (i + 1) + '_';
      assert.deepEqual(
        [record[key + 'longitude'], record[key + 'latitude'], record[key + 'elevation_m']],
        [...p, sample(p)],
      );
    }
  }
});

test('only --all offers estimated resorts for manual decisions and its answers cannot cross versions', () => {
  const pending = batch([lift]);
  const all = batch([lift], true);
  assert.throws(() => pending.run(pending.csv(pending.accept)), /Unexpected/);
  assert.throws(() => all.run(pending.csv(pending.exclude)), /version/);
  assert.equal(all.run().records[0].method, 'terminals');
  assert.deepEqual(all.extraction.review.resorts[0].points, [top, base]);
  const corrected = all.run(all.csv(all.accept));
  assert.equal(corrected.records[0].method, 'boundary');
  assert.deepEqual(
    corrected.review.resorts.map((r) => r.id),
    [other.resort_id],
  );
  const refreshed = batch().run(undefined, all.run().master);
  assert.equal(refreshed.records[0].method, 'pending');
});

test('partial boundary decisions survive replay and accumulate without promoting deferred answers', () => {
  const { data, accept, exclude, csv, run } = batch();
  const first = run(csv(accept, exclude.with(3, '保留')));
  assert.deepEqual(
    first.review.resorts.map((r) => r.id),
    [other.resort_id],
  );
  assert.equal(first.records[1].status, 'needs_review');
  assert.equal(first.records[0].evidence_url, evidence);
  assert.ok(!first.master.includes('追記'));
  const next = run(csv(exclude), first.master);
  assert.deepEqual(
    next.records.map((r) => [r.status, r.method, r.point_count]),
    [
      ['verified', 'boundary', 2],
      ['excluded', 'boundary', 0],
    ],
  );
  assert.equal(next.review.resorts.length, 0);
  assert.equal(next.master, run(undefined, next.master).master);
  assert.equal(next.master, run(csv(accept, exclude), next.master).master);
  assert.throws(() => run(csv(accept.with(4, '140.003')), next.master), /Conflicting/);
  const changed = (p: Position) => sample(p) + 7;
  const replay = masterFiles(data, extractMaster(data, [lift], context, 'v2'), changed, context, next.master);
  const saved: Record<string, unknown> = replay.records[0];
  assert.equal(saved.point_1_longitude, 140.004);
  assert.equal(saved.point_1_elevation_m, 587);
  assert.equal(replay.review.resorts.length, 0);
});

test('reject empty, repeated, skipped and incomplete hand-picked points', () => {
  const { points, accept, csv, run } = batch();
  assert.throws(() => run(csv(points(0))), /No confirmed/);
  assert.throws(() => run(csv(accept.with(6, '140.0040').with(7, '42.006'))), /Duplicate/);
  assert.throws(() => run(csv(points(3).with(6, '').with(7, ''))), /skipped/);
  assert.throws(() => run(csv(points(4).with(11, ''))), /outside/);
  assert.throws(() => run(csv([...points(4), '140.001', '42.002'])));
});

test('reject stale, duplicate, invalid and contradictory answers before writing any points', () => {
  const { data, extraction, accept, exclude, csv, run } = batch();
  assert.throws(() => run(csv()));
  assert.throws(() => run(csv(accept, accept)));
  for (const [i, value] of ['old', 'ski-000003', '別の山', '改変', '141', '41.999', '', 'NaN'].entries())
    assert.throws(() => run(csv(accept.with(i, value))));
  for (const url of ['file:///tmp', 'https://user:pass@example.com/'])
    assert.throws(() => run(csv(accept.with(-2, url))));
  assert.throws(() => run(csv(exclude.with(-1, ' '))));
  assert.throws(() => run(csv(exclude.with(4, '141.001').with(5, '42.003'))));
  const answers = csv(accept);
  assert.throws(() => masterFiles(data, extraction, () => null, context, undefined, answers));
  assert.throws(
    () => masterFiles(data, extraction, sample, { ...context, obstruction: () => 'water' }, undefined, answers),
    /water/,
  );
});

test('offline relief is north-up, includes both corners and distinguishes missing terrain from sea level', () => {
  const grid = relief([140, 42, 140.00001, 42.00001], ([lon, lat]) =>
    lat > 42 ? (lon === 140 ? null : 0) : lon === 140 ? -2 : 123,
  );
  assert.deepEqual([grid.width, grid.height], [2, 2]);
  const buffer = Buffer.from(grid.data, 'base64');
  assert.deepEqual(
    [0, 2, 4, 6].map((n) => buffer.readInt16LE(n)),
    [-32768, 0, -2, 123],
  );
  const large = relief([140, 42, 141, 43], () => 0);
  assert.deepEqual([large.width, large.height], [180, 180]);
});

test('the checked-in master covers the entire catalog and explicit checks use valid IDs and reasons', () => {
  const data = readCatalog('data/ski-resorts');
  const master = readFileSync('data/ski-resorts/master.csv', 'utf8');
  const checks = readFileSync('data/ski-resorts/boundary-checks.csv', 'utf8');
  assert.equal(validateMaster(data, master), data.resorts.length);
  const rows = master.trimEnd().split('\n');
  assert.throws(() => validateMaster(data, rows.slice(0, -1).join('\n')));
  assert.throws(() => validateMaster(data, master + rows[1]));
  assert.throws(() => validateMaster(data, master.replace(',published,', ',unknown,')));
  const header = 'resort_id,reason\n';
  boundaryChecks(checks, data);
  const input = id + ',確認\n';
  assert.equal(boundaryChecks(header + input, catalog(resort)).get(id), '確認');
  for (const invalid of [input + input, 'ski-999999,確認', id + ',', id + ',=SUM(1)'])
    assert.throws(() => boundaryChecks(header + invalid, catalog(resort)));
});
