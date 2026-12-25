import assert from 'node:assert/strict';
import test from 'node:test';
import type { Catalog, Lift } from '../../scripts/ski-resorts/catalog.ts';
import { type Observation, reconcile } from '../../scripts/ski-resorts/survey.ts';

function catalog(...lifts: Lift[]): Catalog {
  return { lifts, areas: [], links: [], overrides: [], published: [], resorts: [], sources: [] };
}

function observation(id = 'obs-a', northMeters = 0): Observation {
  const lat = 36 + (northMeters * 180) / (Math.PI * 6_371_008.8);
  return {
    id,
    coordinates: [
      [138, lat],
      [138.002, lat],
    ],
    start_m: 100,
    end_m: 200,
    resorts: ['ski-000001'],
  };
}

function lift(id = 'lift-000007', status: Lift['properties']['status'] = 'active'): Lift {
  return {
    type: 'Feature',
    id,
    geometry: { type: 'LineString', coordinates: observation().coordinates },
    properties: { version: 'v1', status, start_m: 100, end_m: 200, name_ja: '第1リフト', successors: [] },
  };
}

test('a reversed observation at the 5 m and 10 m limits updates geometry and heights under the reviewed ID', () => {
  const original = lift();
  const next = observation('obs-reversed', 5);
  next.coordinates.reverse();
  next.start_m = 210;
  next.end_m = 90;
  const { changes, lifts } = reconcile(catalog(original), [next], 'v2');
  assert.deepEqual(changes, [
    { lift_id: original.id, observation_id: next.id, action: 'matched', candidates: '', resorts: 'ski-000001' },
  ]);
  assert.deepEqual(lifts, [
    {
      ...original,
      geometry: { type: 'LineString', coordinates: next.coordinates },
      properties: { ...original.properties, start_m: 210, end_m: 90, version: 'v2' },
    },
  ]);
  assert.deepEqual(original, lift());
});

test('missing heights, an 11 m change, a tie or a reversed slope retain the last reviewed measurements', () => {
  const original = lift();
  original.properties.end_m = 105;
  for (const [start_m, end_m] of [
    [null, 105],
    [100, null],
    [89, 105],
    [100, 116],
    [102, 102],
    [105, 100],
  ]) {
    const next = { ...observation('obs-edited', 3), start_m, end_m };
    const { changes, lifts } = reconcile(catalog(original), [next], 'v2');
    assert.equal(changes[0].action, 'height-change');
    assert.deepEqual(lifts, [{ ...original, properties: { ...original.properties, status: 'review_required' } }]);
  }
});

test('a missing lift that reappears remains pending across subsequent snapshots', () => {
  const missing = reconcile(catalog(lift()), [], 'v2');
  assert.equal(missing.lifts[0].properties.status, 'missing');
  assert.equal(missing.changes[0].action, 'missing');
  const observations = [observation('obs-returned', 2)];
  const returned = reconcile(catalog(...missing.lifts), observations, 'v3');
  assert.equal(returned.changes[0].action, 'returned');
  assert.deepEqual(returned.lifts, [lift('lift-000007', 'review_required')]);
  const pending = reconcile(catalog(...returned.lifts), observations, 'v4');
  assert.equal(pending.changes[0].action, 'pending');
  assert.deepEqual(pending.lifts, returned.lifts);
});

test('a nearby change or a competing lift triggers review without allocating replacement IDs', () => {
  const moved = observation('obs-moved', 5.1);
  const nearby = reconcile(catalog(lift()), [moved], 'v2');
  assert.equal(nearby.changes[0].action, 'changed');
  assert.equal(nearby.changes[0].candidates, moved.id);
  assert.deepEqual(nearby.lifts, [lift('lift-000007', 'review_required')]);
  const pair = reconcile(catalog(lift()), [observation('obs-b', 30), observation()], 'v2');
  assert.deepEqual(pair.changes, [
    { lift_id: 'lift-000007', observation_id: null, action: 'ambiguous', candidates: 'obs-a obs-b', resorts: '' },
  ]);
  assert.deepEqual(pair.lifts, nearby.lifts);
});

function parallelLifts() {
  const observations = [observation(), observation('obs-b', 20), observation('obs-c', 40)];
  const lifts = observations.map((o, i) => {
    const record = lift('lift-00000' + (i + 1));
    record.geometry.coordinates = structuredClone(o.coordinates);
    return record;
  });
  return { data: catalog(...lifts), observations };
}

test('replaying the reviewed map preserves each parallel lift by exact geometry, regardless of input order', () => {
  const { data, observations } = parallelLifts();
  const { lifts, changes } = reconcile(data, observations.reverse(), 'v1');
  assert.deepEqual(lifts, data.lifts);
  assert.deepEqual(
    changes.map((r) => [r.lift_id, r.observation_id, r.action, r.candidates]),
    [
      ['lift-000001', 'obs-a', 'matched', ''],
      ['lift-000002', 'obs-b', 'matched', ''],
      ['lift-000003', 'obs-c', 'matched', ''],
    ],
  );
});

test('a single difference blocks replay for the entire chain of competing routes', () => {
  const check = (data: Catalog, observations: Observation[], version = 'v1') => {
    const { changes, lifts } = reconcile(data, observations, version);
    assert.equal(changes.length, 3);
    assert.ok(changes.every((r) => r.action === 'ambiguous' && !r.observation_id && r.candidates));
    assert.ok(lifts.every((l) => l.properties.status === 'review_required'));
  };
  const { data, observations } = parallelLifts();
  check(data, observations, 'v2');
  const [a, b, c] = observations;
  check(data, [a, b]);
  check(data, [a, b, c, observation('obs-d', 60)]);
  for (const edit of [
    { incomplete: true },
    { suspended: true },
    { end_m: null },
    { start_m: 101 },
    { coordinates: b.coordinates },
    { coordinates: [...c.coordinates].reverse() },
    { coordinates: [c.coordinates[0], c.coordinates[0], c.coordinates[1]] },
  ]) {
    check(data, [a, b, { ...c, ...edit }]);
  }
  const last = data.lifts[2];
  last.properties.status = 'review_required';
  check(data, observations);
  last.properties.status = 'active';
  last.geometry.coordinates = b.coordinates;
  check(data, observations);
});

test('a relocation beyond 30 m leaves the old ID missing and creates a separate unreviewed record', () => {
  const moved = observation('obs-far', 30.1);
  const { lifts, changes } = reconcile(catalog(lift()), [moved], 'v2');
  assert.deepEqual(
    changes.map((c) => [c.lift_id, c.observation_id, c.action]),
    [
      ['lift-000007', null, 'missing'],
      ['lift-000008', moved.id, 'new'],
    ],
  );
  assert.deepEqual(lifts[0], lift('lift-000007', 'missing'));
  assert.deepEqual(lifts[1].geometry.coordinates, moved.coordinates);
  assert.deepEqual(lifts[1].properties, {
    start_m: 100,
    end_m: 200,
    version: 'v2',
    status: 'review_required',
    name_ja: '',
    successors: [],
  });
});

test('retired IDs remain reserved and cannot compete with their replacement on the same line', () => {
  const retired = lift('lift-000099', 'retired');
  const replacement = lift();
  retired.properties.successors = [replacement.id];
  const next = [observation(), observation('obs-new', 100)];
  const { changes, lifts } = reconcile(catalog(retired, replacement), next, 'v2');
  assert.deepEqual(lifts[0], retired);
  assert.deepEqual(
    changes.map((c) => [c.lift_id, c.action]),
    [
      [replacement.id, 'matched'],
      ['lift-000100', 'new'],
    ],
  );
});

test('unresolved new observations do not consume IDs between valid discoveries', () => {
  const invalid = [
    { ...observation('o1', 100), suspended: true },
    { ...observation('o2', 200), incomplete: true },
    { ...observation('o3', 300), start_m: null },
    { ...observation('o4', 400), end_m: null },
    { ...observation('o5', 500), end_m: 100 },
    { ...observation('o6', 600), resorts: [] },
  ];
  const { changes, lifts } = reconcile(catalog(), [observation(), ...invalid, observation('obs-b', 700)], 'v1');
  assert.deepEqual(
    lifts.map((l) => l.id),
    ['lift-000001', 'lift-000002'],
  );
  assert.deepEqual(
    changes.slice(1, -1).map((row) => [row.observation_id, row.action, row.lift_id]),
    invalid.map((o) => [o.id, 'unresolved', null]),
  );
});

function automatic(): Catalog {
  const data = catalog();
  data.resorts.push({
    resort_id: 'ski-000001',
    name_ja: '試験スキー場',
    name_en: '',
    prefecture_code: '20',
    municipality_code: '20201',
    source_id: 'source',
    status: 'active',
    selection: 'automatic',
    west: 138,
    south: 36,
    east: 138.002,
    north: 36.01,
    upper_m: 230,
    base_m: 70,
  });
  return data;
}

test('a first inventory accepts the search window edges and the 30 m reference height limits', () => {
  const { links, lifts } = reconcile(automatic(), [observation()], 'v1');
  assert.equal(lifts[0].properties.status, 'active');
  assert.deepEqual(links, [
    { resort_id: 'ski-000001', area_id: '', lift_id: 'lift-000001', role: 'ski', source_id: 'source' },
  ]);
});

test('one uncertain observation prevents automatic assignment of the entire window', () => {
  const extra = observation('obs-b', 100);
  const outside = observation('obs-edge', 100);
  outside.coordinates.splice(1, 0, [138.0021, 36.0009]);
  for (const other of [
    outside,
    { ...extra, incomplete: true },
    { ...extra, suspended: true },
    { ...extra, end_m: null },
  ]) {
    const { lifts, links } = reconcile(automatic(), [observation(), other], 'v1');
    assert.deepEqual(links, []);
    assert.ok(lifts.every((l) => l.properties.status === 'review_required'));
  }
});

test('a shared observation blocks both search windows, including the lifts exclusive to each', () => {
  const data = automatic();
  const first = data.resorts[0];
  data.resorts.push({ ...first, resort_id: 'ski-000002', south: 36.005, north: 36.02 });
  const shared = observation('obs-shared', 800);
  shared.resorts.push('ski-000002');
  const last = { ...observation('obs-b', 1200), resorts: ['ski-000002'] };
  const { lifts, links } = reconcile(data, [observation('obs-a', 400), shared, last], 'v1');
  assert.deepEqual(links, []);
  assert.ok(lifts.every((l) => l.properties.status === 'review_required'));
});

test('automatic assignment requires a connected group, allowing intermediate lifts within 500 m', () => {
  const pair = [observation(), observation('obs-c', 999.8)];
  const apart = reconcile(automatic(), pair, 'v1');
  assert.deepEqual(apart.links, []);
  assert.ok(apart.lifts.every((l) => l.properties.status === 'review_required'));
  const connected = reconcile(automatic(), [...pair, observation('obs-b', 499.9)], 'v1');
  assert.equal(connected.links.length, 3);
  assert.ok(connected.lifts.every((l) => l.properties.status === 'active'));
});

test('unverified facilities, pending selection and an existing review queue cannot authorize new lifts', () => {
  for (const flags of [{ status: 'unverified' }, { selection: 'pending' }]) {
    const data = automatic();
    Object.assign(data.resorts[0], flags);
    const { lifts, links } = reconcile(data, [observation()], 'v1');
    assert.deepEqual(links, []);
    assert.equal(lifts[0].properties.status, 'review_required');
  }
  const pending = automatic();
  pending.lifts.push(lift('lift-000001', 'review_required'));
  assert.deepEqual(reconcile(pending, [observation('replacement', 100)], 'v2').links, []);
  const { lifts, links } = reconcile(pending, [observation(), observation('obs-b', 100)], 'v2');
  assert.deepEqual(links, []);
  assert.ok(lifts.every((l) => l.properties.status === 'review_required'));
});

test('subsequent inventories keep existing links and leave additional lifts for review', () => {
  const data = automatic();
  const first = reconcile(data, [observation()], 'v1');
  const next = reconcile(
    { ...data, lifts: first.lifts, links: first.links },
    [observation(), observation('obs-b', 100)],
    'v2',
  );
  assert.deepEqual(next.links, first.links);
  assert.deepEqual(
    next.lifts.map((l) => l.properties.status),
    ['active', 'review_required'],
  );
});

test('a 31 m reference mismatch or a missing reference height needs operator review', () => {
  for (const ref of [{ upper_m: 231 }, { base_m: 69 }, { upper_m: null }, { base_m: null }]) {
    const data = automatic();
    Object.assign(data.resorts[0], ref);
    const { links, lifts } = reconcile(data, [observation()], 'v1');
    assert.deepEqual(links, []);
    assert.equal(lifts[0].properties.status, 'review_required');
  }
});
