import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { updateMaster, validateMaster } from '../../scripts/mountains/master.ts';

const root = 'data/mountains';

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

test('the checked-in master validates offline and retains the nationwide inventory', (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('offline'));
  const { tag } = JSON.parse(readFileSync(join(root, 'source-versions.json'), 'utf8'));
  const rows = validateMaster(root);
  if (tag === 'v2026.12.1') {
    assert.equal(rows.length, 17055);
    assert.equal(rows.filter((r) => r.point_type === 'representative').length, 15996);
    // The first import must preserve every byte of Powdercrawl's previous master.
    assert.equal(
      sha256(readFileSync(join(root, 'master.csv'))),
      '87180a2f8f87e60dc59fd14fe246493fbb71c99b948a6558525a82eac624671e',
    );
  }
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

const header =
  'mountain_id,name_ja,readings,aliases,romaji,prefecture_ids,prefecture_codes,region_ids,areas,point_type,longitude,latitude,elevation_m,elevation_source,source_ref';
const summit =
  'mountain-000396,富士山,ふじさん|けんがみね,剣ヶ峯|剣ヶ峰|富岳|芙蓉峰|霊峰富士,Fujisan|Kengamine,yamanashi|shizuoka,19|22,chubu,富士山とその周辺,summit,138.727373,35.360738,3776,gsi-major,gsi-major/396';
const label =
  'mountain-001060,久部良岳,くぶらだけ,,Kuburadake,okinawa,47,kyushu,,representative,122.957717,24.454138,192,gsi-dem10b,gsi-natural/15/27575/14087';
const master = [header, summit, label, ''].join('\n');
// Move the ID and add extra fields to exercise selection by name.
function releaseRow(row: string, prefectures: string, extra: string) {
  const [id, ...fields] = row.split(',');
  return [prefectures, ...fields, extra, id].join(',');
}
const release = [
  releaseRow(header, 'prefectures', 'extra'),
  releaseRow(label, '沖縄県', ''),
  releaseRow(summit, '山梨県|静岡県', '"ignored, even with commas"'),
  '',
].join('\n');

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mountains-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preview = join(dir, 'preview');
  mkdirSync(preview);
  for (const target of [dir, preview]) writeFileSync(join(target, 'master.csv'), 'previous\n');
  const read = (target: string) => readFileSync(join(target, 'master.csv'), 'utf8');
  const pin = {
    repository: 'https://github.com/codemountains/mountainset-jp',
    tag: 'v2026.12.1',
    schema_version: 1,
    sha256: sha256(release),
    master_sha256: sha256(master),
  };
  const source = {
    csv: release,
    metadata: { version: pin.tag, schema_version: 1, points: 2, missing_elevations: 0 },
    status: 200,
  };
  const requests: string[] = [];
  const base = pin.repository + '/releases/download/' + pin.tag + '/';
  t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    requests.push(String(url));
    if (String(url) === base + 'mountains.csv') return new Response(source.csv, { status: source.status });
    assert.equal(String(url), base + 'metadata.json');
    return Response.json({
      name: 'MountainSet JP',
      ...source.metadata,
      summits: 1,
      representatives: 1,
      prefectures: 3,
      csv: { columns: source.csv.split('\n')[0].split(','), encoding: 'UTF-8', list_separator: '|', missing: '' },
    });
  });
  const update = (target: string) => {
    writeFileSync(join(dir, 'source-versions.json'), JSON.stringify(pin));
    return updateMaster(dir, target);
  };
  return { dir, preview, read, update, pin, source, requests };
}

test('preview and write fetch the pinned release independently and project the same 15 columns', async (t) => {
  const { dir, preview, read, update, pin, requests } = fixture(t);
  pin.master_sha256 = sha256('previous\n');
  await update(preview);
  assert.equal(read(preview), master);
  assert.equal(read(dir), 'previous\n');
  await assert.rejects(update(dir), /SHA-256.*master\.csv/);
  assert.equal(read(dir), 'previous\n');
  pin.master_sha256 = sha256(master);
  await update(dir);
  assert.equal(read(dir), master);
  assert.equal(requests.filter((url) => url.endsWith('/mountains.csv')).length, 3);
  assert.equal(requests.filter((url) => url.endsWith('/metadata.json')).length, 3);
  assert.equal(validateMaster(dir).length, 2);
  writeFileSync(join(dir, 'master.csv'), master.replace('久部良岳', '久部良山'));
  assert.throws(() => validateMaster(dir), /SHA-256.*master\.csv/);
});

test('missing representative elevations stay distinct from zero metres', async (t) => {
  const { preview, read, update, source, pin } = fixture(t);
  for (const elevation of ['0,gsi-dem10b', ',']) {
    source.csv = release.replace('192,gsi-dem10b', elevation);
    source.metadata.missing_elevations = elevation === ',' ? 1 : 0;
    pin.sha256 = sha256(source.csv);
    await update(preview);
    assert.equal(read(preview), master.replace('192,gsi-dem10b', elevation));
  }
});

test('download failures, mismatched releases and unsupported schemas preserve reviewed files', async (t) => {
  const { dir, preview, read, update, source, pin } = fixture(t);
  async function rejects(reason: RegExp) {
    for (const target of [preview, dir]) {
      await assert.rejects(update(target), reason);
      assert.equal(read(target), 'previous\n');
    }
  }
  source.status = 404;
  await rejects(/HTTP 404/);
  source.status = 200;
  source.csv = release.replace('久部良岳', '久部良山');
  await rejects(/SHA-256.*mountains\.csv/);
  source.csv = release;
  source.metadata.points = 3;
  await rejects(/counts/);
  source.metadata.points = 2;
  source.metadata.version = 'v2026.12.2';
  await rejects(/version/);
  source.metadata.version = pin.tag;
  source.metadata.schema_version = 2;
  await rejects(/schema/);
  pin.schema_version = 2;
  await rejects(/schema_version/);
});

test('a matching CSV digest cannot bypass validation of the columns, IDs, coordinates or elevations', async (t) => {
  const { dir, preview, read, update, source, pin } = fixture(t);
  for (const [before, after, reason] of [
    ['mountain_id', 'id', /columns/],
    ['extra', 'mountain_id', /Duplicate column/],
    ['mountain-001060', 'mountain-000396', /Duplicate mountain ID/],
    ['mountain-001060', 'ski-001060', /mountain_id/],
    ['久部良岳', '=cmd', /name_ja/],
    ['138.727373', 'NaN', /longitude/],
    ['35.360738', '47', /latitude/],
    ['138.727373,35.360738', '122.957717,24.454138', /Duplicate coordinates/],
    ['19|22', '19|23', /prefectures/],
    ['3776', '4001', /elevation_m/],
    ['gsi-dem10b', 'gsi-major', /representative/],
    ['gsi-major/396', 'gsi-natural/15/27575/14087', /summit/],
  ] as const) {
    source.csv = release.replace(before, after);
    pin.sha256 = sha256(source.csv);
    await assert.rejects(update(preview), reason);
    assert.equal(read(preview), 'previous\n');
    assert.equal(read(dir), 'previous\n');
  }
});
