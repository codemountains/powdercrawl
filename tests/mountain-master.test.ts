import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { generateMaster, readCatalog, readSamples, sampleCsv, validateMaster } from '../scripts/mountains/master.ts';

const root = 'data/mountains';

test('the offline build reproduces every checked-in mountain and retains the nationwide inventory', () => {
  const rows = validateMaster(root);
  const points = new Map(rows.map((row) => [row.mountain_id, row]));
  // Additions must not displace any original ID, including low mountains and homonyms.
  for (let i = 1; i <= 17055; i++) {
    const id = 'mountain-' + String(i).padStart(6, '0');
    assert.ok(points.has(id), id);
  }
  assert.equal(new Set(rows.flatMap((r) => r.prefecture_ids.split('|'))).size, 47);
  const listed = new Set(rows.filter((r) => r.point_type === 'summit').map((r) => r.source_ref));
  assert.equal(listed.size, 1059);
  for (let i = 1; i <= listed.size; i++) assert.ok(listed.has('gsi-major/' + i));
  assert.ok(rows.filter((r) => r.name_ja === '丸山' && r.prefecture_codes === '01').length >= 69);
  const fuji = points.get('mountain-000396')!;
  assert.deepEqual(
    [fuji.name_ja, fuji.longitude, fuji.latitude, fuji.elevation_m, fuji.elevation_source, fuji.source_ref],
    ['富士山', 138.727373, 35.360738, 3776, 'gsi-major', 'gsi-major/396'],
  );
  const border = points.get('mountain-000348')!;
  assert.equal(border.prefecture_ids, 'saitama|yamanashi|nagano');
  assert.equal(border.prefecture_codes, '11|19|20');
  assert.equal(border.region_ids, 'kanto|chubu');
  assert.equal(points.get('mountain-000081')!.name_ja, '１８３９峰');
  assert.equal(points.get('mountain-005708')!.aliases, '𥹖塚');
  assert.equal(points.get('mountain-000026')!.romaji, 'Uenshiridake|Wenshiridake');
  assert.equal(points.get('mountain-001086')!.romaji, 'Horadake');
  const hakuba = points.get('mountain-000463')!;
  assert.equal(hakuba.name_ja, '乗鞍岳');
  assert.ok(hakuba.aliases.split('|').includes('白馬乗鞍岳'));
  assert.ok(hakuba.romaji.split('|').includes('Hakubanorikuradake'));
  assert.ok(hakuba.areas.split('|').includes('北アルプス'));
  assert.doesNotMatch(points.get('mountain-000546')!.aliases, /白馬/);
  assert.equal(points.get('mountain-000156')!.name_ja, '八甲田山（大岳）');
  assert.equal(points.get('mountain-000157')!.name_ja, '八甲田山（高田大岳）');
  for (const [id, name] of [
    ['014913', '八甲田山'],
    ['010470', '神楽ヶ峰'],
    ['014201', 'チセヌプリ'],
    ['016651', '前十勝'],
  ]) {
    const r = points.get('mountain-' + id)!;
    assert.deepEqual([r.name_ja, r.point_type, r.elevation_source], [name, 'representative', 'gsi-dem10b']);
    assert.ok(Number.isInteger(r.elevation_m));
  }
});

const summit = 'mountain-000002,乗鞍岳,のりくらだけ,,新潟県|長野県,北アルプス,137.799157,36.788274,gsi-major/463,2469';
const label = 'mountain-000001,乗鞍岳,のりくらだけ,,岐阜県,,137.550403,36.107018,gsi-natural/15/28904/12855,';
const alias = 'mountain-000002,白馬乗鞍岳|はくばのりくらだけ,https://example.com/map';
const dem = 'mountain-000001,137.550403,36.107018,';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mountains-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, root);
  mkdirSync(input, { recursive: true });
  const headers = {
    'catalog.csv':
      'mountain_id,name_ja,readings,aliases,prefectures,areas,longitude,latitude,source_ref,listed_elevation_m',
    'aliases.csv': 'mountain_id,aliases,evidence_url',
    'dem.csv': 'mountain_id,longitude,latitude,elevation_m',
  };
  const set = (file: keyof typeof headers, ...lines: string[]) => {
    writeFileSync(join(input, file), [headers[file], ...lines, ''].join('\n'));
  };
  set('catalog.csv', summit, label);
  set('aliases.csv', alias);
  set('dem.csv', dem);
  const cli = fileURLToPath(new URL('../scripts/mountains/cli.ts', import.meta.url));
  const run = (...args: string[]) =>
    execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), cli, ...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  return { dir, input, set, run, build: () => generateMaster(readCatalog(input), readSamples(input)) };
}

test('IDs survive renaming and reordering, and missing DEM heights remain distinct from zero', (t) => {
  const { set, build } = fixture(t);
  const {
    master,
    records: [first, second],
  } = build();
  assert.equal(first.mountain_id, 'mountain-000001');
  assert.equal(first.elevation_m, null);
  assert.equal(first.elevation_source, '');
  assert.equal(first.aliases, '');
  assert.equal(second.elevation_m, 2469);
  assert.equal(second.aliases, '白馬乗鞍岳|はくばのりくらだけ');
  set('catalog.csv', label, summit);
  assert.equal(build().master, master);
  set('catalog.csv', label.replace('乗鞍岳', '乗鞍'), summit);
  set('dem.csv', dem + '0');
  const [renamed] = build().records;
  assert.equal(renamed.mountain_id, first.mountain_id);
  assert.equal(renamed.elevation_m, 0);
  assert.equal(renamed.elevation_source, 'gsi-dem10b');
});

test('the catalog rejects ambiguous identities, broken source references and incomplete geography', (t) => {
  const { input, set } = fixture(t);
  for (const [other, reason] of [
    [label.replace('000001', '000002'), /Duplicate mountain ID/],
    [summit.replace('000002', '000003'), /Duplicate coordinates/],
    [label.replace('gsi-natural/15/28904/12855,', 'gsi-major/463,2000'), /Duplicate GSI number/],
    [label.replace('28904', '28905'), /Wrong natural name tile/],
    [label + '1234', /Incomplete GSI/],
    [label.replace('岐阜県', '岐阜県|岐阜県'), /Duplicate prefecture/],
    [label.replace('のりくらだけ', 'のりくらだけ|のりくらだけ'), /Duplicate reading/],
  ] as const) {
    set('catalog.csv', summit, other);
    assert.throws(() => readCatalog(input), reason);
  }
  for (const [before, after] of [
    ['mountain-000002', 'ski-000002'],
    ['乗鞍岳', '=cmd'],
    ['乗鞍岳', ''],
    ['乗鞍岳', '\uFFFD'],
    ['のりくらだけ', ''],
    ['のりくらだけ', 'のりくらだけ|'],
    ['のりくらだけ', 'x'],
    ['新潟県', '新潟'],
    ['新潟県|長野県', ''],
    ['137.799157', 'NaN'],
    ['137.799157', '36.788274'],
    ['36.788274', '47'],
    ['2469', '4001'],
    ['2469', '2469.5'],
  ]) {
    set('catalog.csv', summit.replace(before, after));
    assert.throws(() => readCatalog(input), /catalog\.csv:2/);
  }
  writeFileSync(join(input, 'catalog.csv'), 'mountain_id,name\n');
  assert.throws(() => readCatalog(input), /Invalid columns/);
  set('catalog.csv');
  assert.throws(() => readCatalog(input), /Empty mountain/);
});

test('supplemental aliases require evidence, a known ID and a distinct normalized spelling', (t) => {
  const { set, input } = fixture(t);
  for (const [before, after, reason] of [
    ['000002', '999999', /Unknown mountain/],
    ['https://example.com/map', 'file:///map', /aliases.csv:2/],
    ['白馬乗鞍岳', '＋test', /aliases.csv:2/],
    ['白馬乗鞍岳', '山|=cmd', /aliases.csv:2/],
    ['白馬乗鞍岳', 'ﾉﾘｸﾗﾀﾞｹ', /Duplicate alias/],
    ['白馬乗鞍岳', '八ヶ岳|八ケ岳', /Duplicate alias/],
  ] as const) {
    set('aliases.csv', alias.replace(before, after));
    assert.throws(() => readCatalog(input), reason);
  }
});

test('each representative point needs exactly one matching sample and listed summits accept none', (t) => {
  const { set, build } = fixture(t);
  set('dem.csv');
  assert.throws(build, /Missing or stale/);
  set('dem.csv', dem.replace('36.107018', '36.107019'));
  assert.throws(build, /Missing or stale/);
  set('dem.csv', dem, dem);
  assert.throws(build, /Duplicate DEM/);
  set('dem.csv', dem, dem.replace('000001', '000002'));
  assert.throws(build, /Unexpected DEM/);
  set('dem.csv', dem + '1e3');
  assert.throws(build, /dem.csv:2/);
  assert.throws(
    () => sampleCsv([{ mountain_id: 'mountain-000001', longitude: 137.55, latitude: 36.107, elevation_m: 83886 }]),
    /Invalid DEM elevation/,
  );
});

test('CLI previews stay separate and stale or invalid inputs cannot overwrite a reviewed master', (t) => {
  const { dir, input, set, run, build } = fixture(t);
  const path = join(input, 'master.csv');
  writeFileSync(path, 'previous\n');
  assert.throws(() => validateMaster(input), /differs/);
  run('generate');
  assert.equal(readFileSync(path, 'utf8'), 'previous\n');
  assert.equal(readFileSync(join(dir, '.tmp/mountains/master.csv'), 'utf8'), build().master);
  run('generate', '--write');
  const saved = readFileSync(path, 'utf8');
  assert.equal(saved, build().master);
  assert.equal(validateMaster(input).length, 2);
  set('dem.csv', dem.replace('36.107018', '36.107019'));
  assert.throws(() => run('generate', '--write'), /Missing or stale/);
  assert.equal(readFileSync(path, 'utf8'), saved);
});

test('sampling keeps unchanged points and refreshes moved points only in the selected run', (t) => {
  const { dir, input, set, run } = fixture(t);
  set('dem.csv', dem + '2500');
  const cache = join(dir, '.tmp/mountains/winter/tiles');
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, '14-14452-6427.png.404'), '');
  assert.match(run('sample', '--run', 'winter'), /Sampling 0 of 1/);
  const preview = join(dir, '.tmp/mountains/dem.csv');
  assert.equal(readFileSync(preview, 'utf8'), readFileSync(join(input, 'dem.csv'), 'utf8'));
  set('catalog.csv', summit, label.replace('36.107018', '36.107019'));
  assert.match(run('sample', '--run', 'winter'), /Sampling 1 of 1/);
  assert.match(readFileSync(preview, 'utf8'), /36.107019,\n$/);
  assert.match(readFileSync(join(input, 'dem.csv'), 'utf8'), /36.107018,2500\n$/);
  run('sample', '--run', 'winter', '--write');
  assert.equal(readFileSync(preview, 'utf8'), readFileSync(join(input, 'dem.csv'), 'utf8'));
  assert.throws(() => run('sample', '--run', '..'), /Usage/);
});
