import assert from 'node:assert/strict';
import test from 'node:test';
import { type Catalog, type Lift, readCatalog, validateCatalog } from '../../scripts/ski-resorts/catalog.ts';
import { generate } from '../../scripts/ski-resorts/generate.ts';
import { type Observation, reconcile } from '../../scripts/ski-resorts/survey.ts';

const resort_id = 'ski-000001',
  source_id = 'operator';
const reference = { resort_id, area_id: '', source_id };
function fixture(): Catalog {
  const lifts: Lift[] = [
    [500, 1000],
    [1800, 1100],
    [50, 900],
  ].map(([start_m, end_m], i) => ({
    type: 'Feature',
    id: 'lift-00000' + (i + 1),
    properties: { status: 'active', start_m, end_m, version: 'v1', name_ja: '', successors: [] },
    geometry: {
      type: 'LineString',
      coordinates: [
        [138 + i / 100, 36],
        [138 + i / 100, 36.01],
      ],
    },
  }));
  return {
    resorts: [
      {
        resort_id,
        name_ja: 'Test',
        name_en: '',
        status: 'active',
        selection: 'manual',
        source_id,
        prefecture_code: '20',
        municipality_code: '20201',
        west: 137.9,
        east: 138.1,
        south: 35.9,
        north: 36.1,
        upper_m: 1800,
        base_m: 500,
      },
    ],
    sources: [{ source_id, url: 'https://example.com/', verified_at: '2026-01-01' }],
    areas: [],
    lifts,
    links: lifts.map(({ id }, i) => ({ ...reference, lift_id: id, role: i === 2 ? 'access' : 'ski' })),
    overrides: [],
    published: [],
  };
}

test('the reviewed catalogue is valid without network access', () => {
  const data = readCatalog('data/ski-resorts');
  assert.ok(data.resorts.length);
  assert.deepEqual(
    generate(data).diagnostics.filter((d) => d.severity === 'ERROR'),
    [],
  );
});

test('unmapped survey windows stay out of lift review until a route appears', () => {
  const data = fixture();
  data.resorts[0].selection = 'pending';
  data.links = [];
  data.lifts = [];
  assert.deepEqual(generate(data).diagnostics, []);
  const route: Observation = {
    id: 'obs-a',
    coordinates: [
      [138, 36],
      [138, 36.01],
    ],
    start_m: null,
    end_m: null,
    incomplete: true,
    resorts: [resort_id],
  };
  assert.ok(generate(data, [route]).diagnostics.some((d) => d.severity === 'REVIEW'));
});

test('resort extrema span different areas and exclude the lower access station', () => {
  const data = fixture();
  data.areas = ['area-000001', 'area-000002'].map((area_id, i) => ({
    area_id,
    resort_id,
    name_ja: 'Hill ' + i,
    source_id,
  }));
  for (const [i, a] of data.areas.entries()) data.links[i].area_id = a.area_id;
  const { proposed } = generate(data);
  assert.equal(proposed.length, 6);
  assert.deepEqual(
    proposed.filter((p) => !p.area_id).map((p) => [p.end, p.elevation_m]),
    [
      ['base', 500],
      ['upper', 1800],
    ],
  );
  data.published = proposed;
  validateCatalog(data);
  data.lifts.reverse();
  assert.deepEqual(generate(data).proposed, proposed);
  assert.ok(generate(data).diff.every((row) => row.change === 'unchanged'));
});

test('a new route with equal endpoint heights holds back an otherwise valid resort update', () => {
  const data = fixture();
  const published = generate(data).proposed;
  assert.equal(published.find((p) => p.end === 'base')?.elevation_m, 500);
  const observations: Observation[] = data.lifts.map(({ id, geometry, properties }) => ({
    id: 'obs-' + id,
    coordinates: geometry.coordinates,
    start_m: properties.start_m,
    end_m: properties.end_m,
    resorts: [resort_id],
  }));
  observations[0].start_m = 501;
  observations.push({
    id: 'obs-flat',
    coordinates: [
      [138.03, 36],
      [138.03, 36.001],
    ],
    start_m: 499,
    end_m: 499,
    resorts: [resort_id],
  });
  const { changes, lifts, links } = reconcile(data, observations, 'v2');
  assert.equal(changes.find((c) => c.observation_id === 'obs-flat')?.action, 'unresolved');
  const review = { ...data, lifts, links };
  const result = generate(review, observations);
  assert.equal(result.candidates.find((p) => p.end === 'base')?.elevation_m, 501);
  assert.deepEqual(generate(review, observations.slice(0, -1)).proposed, result.candidates);
  assert.ok(result.diagnostics.some((d) => d.severity === 'REVIEW' && d.resort_id === resort_id));
  assert.deepEqual(result.proposed, []);
  assert.deepEqual(generate({ ...review, published }, observations).proposed, published);
});

test('a fixed coordinate works without a lift and an explicitly set elevation wins over DEM', () => {
  const data = fixture();
  data.lifts = [];
  data.links = [];
  data.overrides = [
    {
      ...reference,
      end: 'upper',
      mode: 'fixed',
      lift_id: '',
      longitude: 138,
      latitude: 36,
      elevation_m: 1801,
      reason: 'Survey',
    },
    {
      ...reference,
      end: 'base',
      mode: 'fixed',
      lift_id: '',
      longitude: 138,
      latitude: 36.01,
      elevation_m: null,
      reason: 'Survey',
    },
  ];
  assert.equal(generate(data).proposed.length, 0);
  const out = generate(data, [], () => 501);
  assert.deepEqual(
    out.proposed.map((p) => p.elevation_m),
    [501, 1801],
  );
  assert.ok(out.proposed.every((p) => p.lift_id === ''));
  validateCatalog({ ...data, published: out.proposed });
  data.overrides[0].elevation_m = 500;
  assert.ok(generate(data, [], () => 501).diagnostics.some((d) => d.severity === 'ERROR'));
});

test('lift overrides follow the selected endpoint, preserve a height and never fall back to another lift', () => {
  const data = fixture();
  data.resorts[0].upper_m = 1000;
  data.overrides = [
    {
      ...reference,
      end: 'upper',
      mode: 'lift',
      lift_id: data.lifts[0].id,
      longitude: 138,
      latitude: 36.01,
      elevation_m: 1007,
      reason: 'Reviewed',
    },
  ];
  data.published = generate(data).proposed;
  const before = data.published.find((p) => p.end === 'upper')!;
  assert.equal(before.elevation_m, 1007);
  data.lifts[0].geometry.coordinates[1][1] += 0.00001;
  const after = generate(data).proposed.find((p) => p.end === 'upper')!;
  assert.notEqual(before.latitude, after.latitude);
  assert.equal(after.elevation_m, 1007);
  data.lifts[0].properties.status = 'missing';
  const held = generate(data);
  assert.deepEqual(held.proposed, data.published);
  assert.equal(held.candidates.length, 0);
  assert.ok(held.diff.every((d) => d.change === 'unresolved'));
});

test('a changed winning lift or shifted override cannot silently replace published points', () => {
  const data = fixture();
  data.published = generate(data).proposed;
  data.lifts[0].properties.end_m = 1802;
  const result = generate(data);
  assert.deepEqual(result.proposed, data.published);
  assert.ok(result.diagnostics.some((d) => d.reason.includes('lift changed')));
  assert.equal(result.diff.find((d) => d.new_lift === 'lift-000001' && d.change === 'updated')?.delta_m, 2);
  data.lifts[0].properties.end_m = 1000;
  data.overrides = [
    {
      ...reference,
      end: 'upper',
      mode: 'lift',
      lift_id: data.lifts[1].id,
      longitude: 138.04,
      latitude: 36,
      elevation_m: null,
      reason: 'Review',
    },
  ];
  assert.ok(generate(data).diagnostics.some((d) => d.reason.includes('anchor')));
});

test('a tie, missing confirmation, unknown role, or over 30 m reference gap keeps the pair out of release', () => {
  const data = fixture();
  data.resorts[0].upper_m = 1830;
  assert.equal(generate(data).proposed.length, 2);
  data.resorts[0].upper_m = 1831;
  assert.equal(generate(data).proposed.length, 0);
  data.resorts[0].upper_m = null;
  data.links[2].role = 'unknown';
  assert.equal(generate(data).proposed.length, 0);
  data.links[2].role = 'connection';
  data.lifts[0].properties.end_m = 1800;
  assert.equal(generate(data).proposed.length, 0);
  data.lifts[0].properties.end_m = 1000;
  data.resorts[0].selection = 'pending';
  assert.equal(generate(data).proposed.length, 0);
});

test('fixed points outside the search window or on top of each other cannot be released', () => {
  const data = fixture();
  data.overrides = [
    {
      ...reference,
      end: 'upper',
      mode: 'fixed',
      lift_id: '',
      longitude: 144,
      latitude: 43,
      elevation_m: 1800,
      reason: 'Survey',
    },
  ];
  const outside = generate(data);
  assert.equal(outside.proposed.length, 0);
  assert.ok(outside.diagnostics.some((d) => d.reason.includes('outside')));
  data.overrides.push({ ...data.overrides[0], end: 'base', elevation_m: 500 });
  const same = generate(data);
  assert.ok(same.diagnostics.some((d) => d.severity === 'ERROR'));
  assert.throws(() => validateCatalog({ ...data, published: same.candidates }), /Coincident endpoints/);
});
