import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { type Catalog, geojson, type Lift, readCatalog, validateCatalog } from '../../scripts/ski-resorts/catalog.ts';

const lift: Lift = {
  type: 'Feature',
  id: 'lift-000001',
  geometry: {
    type: 'LineString',
    coordinates: [
      [140, 43],
      [140.01, 43.01],
    ],
  },
  properties: { status: 'active', start_m: 500, end_m: 900, version: 'v1', successors: [], name_ja: '' },
};

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'ski-catalog-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'published'));
  function rows(file: string, ...lines: string[]) {
    const [header] = readFileSync(join('data/ski-resorts', file), 'utf8').split(/\r?\n/, 1);
    writeFileSync(join(root, file), [header, ...lines].join('\n'));
  }
  rows('sources.csv', 'operator,https://example.com/,2026-01-01');
  rows(
    'resorts.csv',
    'ski-000001,"Snow, Park",,01,01234,operator,active,139.9,42.9,140.1,43.1,900,500,manual',
    'ski-000002,Other,,01,01234,operator,unverified,141,43,141.1,43.1,,,pending',
  );
  rows('areas.csv', 'area-000001,ski-000001,West,operator');
  rows('resort-lifts.csv', 'ski-000001,area-000001,lift-000001,ski,operator');
  rows('overrides.csv', 'ski-000001,,base,lift,lift-000001,140,43,,Verified route,operator');
  rows(
    'published/ski-resorts.csv',
    'point-ski-000001-upper,ski-000001,,"Snow, Park",upper,140.01,43.01,900,lift-000001,operator,2026-01-01',
    'point-ski-000001-base,ski-000001,,"Snow, Park",base,140,43,500,lift-000001,operator,2026-01-01',
  );
  writeFileSync(join(root, 'lifts.geojson'), geojson([lift]));
  return { root, rows };
}

test('the checked-in ski resort catalog passes validation', () => {
  assert.ok(readCatalog('data/ski-resorts').resorts.length);
});

test('CSV preserves quoted names, leading zeros, numeric heights and missing values', (t) => {
  const { root } = fixture(t);
  const [resort, other] = readCatalog(root).resorts;
  assert.equal(resort.name_ja, 'Snow, Park');
  assert.equal(resort.municipality_code, '01234');
  assert.equal(resort.upper_m, 900);
  assert.equal(other.upper_m, null);
});

test('readCatalog reports invalid headers and rejects malformed values before resolving references', (t) => {
  const { root, rows } = fixture(t);
  for (const header of ['url,source_id,verified_at', '"source_id,url",verified_at']) {
    writeFileSync(join(root, 'sources.csv'), header);
    assert.throws(() => readCatalog(root), /Invalid columns .*sources\.csv/);
  }
  for (const row of ['operator,file:///tmp/example,2026-01-01', 'operator,https://example.com/,2026-02-30']) {
    rows('sources.csv', row);
    assert.throws(() => readCatalog(root), /sources\.csv:2/);
  }
});

test('optional resort and lift names reject spreadsheet formulas', (t) => {
  const { root, rows } = fixture(t);
  const properties = { ...lift.properties, name_ja: '=1+1' };
  writeFileSync(join(root, 'lifts.geojson'), geojson([{ ...lift, properties }]));
  assert.throws(() => readCatalog(root), /name_ja/);
  writeFileSync(join(root, 'lifts.geojson'), geojson([lift]));
  rows('resorts.csv', 'ski-000001,Snow,=1+1,01,01234,operator,active,139.9,42.9,140.1,43.1,900,500,manual');
  assert.throws(() => readCatalog(root), /name_en/);
});

test('GeoJSON requires at least two longitude-latitude pairs within the supported bounds', (t) => {
  const { root } = fixture(t);
  const line = lift.geometry.coordinates;
  for (const coordinates of [
    line.slice(0, 1),
    line.map(([lon, lat]) => [lat, lon]),
    line.map((point) => [...point, 500]),
  ]) {
    const feature = { ...lift, geometry: { ...lift.geometry, coordinates } };
    writeFileSync(join(root, 'lifts.geojson'), JSON.stringify({ type: 'FeatureCollection', features: [feature] }));
    assert.throws(() => readCatalog(root), /coordinates/);
  }
});

function invalid(data: Catalog, pattern: RegExp, mutate: (copy: Catalog) => void) {
  const copy = structuredClone(data);
  mutate(copy);
  assert.throws(() => validateCatalog(copy), pattern);
}

test('catalog references must resolve within a resort and respect lift roles and overrides', (t) => {
  const data = readCatalog(fixture(t).root);
  invalid(data, /Duplicate key/, (d) => d.links.push(d.links[0]));
  invalid(data, /Unknown source or resort/, (d) => d.sources.pop());
  invalid(data, /Unknown area/, (d) => {
    d.areas[0].resort_id = 'ski-000002';
  });
  invalid(data, /Unknown lift/, (d) => d.lifts.pop());
  invalid(data, /Not a ski lift/, (d) => {
    d.links[0].role = 'access';
  });
  invalid(data, /Invalid override mode/, (d) => {
    d.overrides[0].mode = 'fixed';
  });
  invalid(data, /Invalid successor/, (d) => d.lifts[0].properties.successors.push(lift.id));
});

test('each published scope needs an ordered upper and base pair under stable IDs', (t) => {
  const data = readCatalog(fixture(t).root);
  invalid(data, /Inverted reference heights/, (d) => {
    d.resorts[0].upper_m = 490;
  });
  invalid(data, /Indeterminate endpoint order/, (d) => {
    d.lifts[0].properties.end_m = 500;
  });
  invalid(data, /Indeterminate endpoint order/, (d) => d.lifts[0].geometry.coordinates.push([140, 43]));
  invalid(data, /Bad point ID/, (d) => {
    d.published[0].end = 'base';
  });
  invalid(data, /Invalid pair/, (d) => d.published.pop());
  invalid(data, /Invalid pair/, (d) => {
    d.published[0].elevation_m = 500;
  });
  invalid(data, /Missing resort pair/, (d) => {
    for (const p of d.published) {
      p.area_id = 'area-000001';
      p.point_id = `point-area-000001-${p.end}`;
    }
  });
});
