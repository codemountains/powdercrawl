import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { obsdlRequest, parseObsdl } from '@powdercrawl/snow-data/jma/obsdl';
import { DAY } from '@powdercrawl/snow-data/jma/source';

const day = Date.parse('2026-12-07T00:00:00+09:00');
const stations = [
  { id: '14163', obsdlId: 's47412', area: '石狩', name: '札幌' },
  { id: '48141', obsdlId: 'a0396', area: '長野', name: '白馬' },
];
const fixture = await readFile(new URL('./fixtures/jma/20261207-obsdl.csv', import.meta.url));
const bytes = (data: Uint8Array) => Uint8Array.from(data).buffer;

test('requests all three hourly elements and identifiable stations in one POST for a JST date', async () => {
  const request = obsdlRequest(Date.parse('2027-01-01T00:00:00+09:00'), stations);
  assert.equal(request.url, 'https://www.data.jma.go.jp/risk/obsdl/show/table');
  assert.equal(request.method, 'POST');
  const body = new URLSearchParams(await request.text());
  assert.deepEqual(JSON.parse(body.get('ymdList')!), ['2027', '2027', '1', '1', '1', '1']);
  assert.deepEqual(JSON.parse(body.get('stationNumList')!), ['s47412', 'a0396']);
  assert.deepEqual(JSON.parse(body.get('elementNumList')!), [
    ['703', ''],
    ['605', ''],
    ['401', ''],
  ]);
  assert.equal(body.get('aggrgPeriod'), '9');
  assert.equal(body.get('fukenFlag'), '1');
  assert.equal(body.get('csvFlag'), '1');
  assert.throws(() => obsdlRequest(day, [stations[0], stations[0]]), /unique station/);
});

test('preserves the published values and flags by station and hour including the following midnight', () => {
  const parsed = parseObsdl(bytes(fixture), day, stations.toReversed());
  const hakuba = parsed.get('48141')!;
  const sapporo = parsed.get('14163')!;
  assert.equal(hakuba.length, 24);
  assert.deepEqual(hakuba[11], {
    weather: { value: null, quality: 0, homogeneity: 1 },
    relativeHumidity: { value: 88, quality: 8, homogeneity: 1 },
    sunshineDuration: { value: 0, quality: 8, homogeneity: 1 },
  });
  assert.deepEqual(hakuba[23].sunshineDuration, { value: null, quality: 8, homogeneity: 1 });
  assert.deepEqual(sapporo[11].sunshineDuration, { value: 0.8, quality: 8, homogeneity: 1, noPhenomenon: 0 });
  assert.deepEqual(sapporo[23], {
    weather: { value: 12, quality: 8, homogeneity: 1 },
    relativeHumidity: { value: 89, quality: 8, homogeneity: 1 },
    sunshineDuration: { value: 0, quality: 8, homogeneity: 1, noPhenomenon: 1 },
  });
});

test('rejects partial downloads, unmatched stations and incorrect dates before publication', () => {
  assert.throws(() => parseObsdl(bytes(fixture), day, stations.slice(1)), /unknown or duplicate station/);
  assert.throws(() => parseObsdl(bytes(fixture), day - DAY, stations), /observation hour/);
  // Latin-1 round trips the existing Shift_JIS header verbatim when modifying ASCII data fields.
  const csv = fixture.toString('latin1');
  const altered = (from: string, to: string) => bytes(Buffer.from(csv.replace(from, to), 'latin1'));
  assert.throws(() => parseObsdl(altered(',12,8,1,89,', ',12,,1,89,'), day, stations), /quality/);
  assert.throws(() => parseObsdl(altered('2026/12/8 00:00:00', '2026/12/7 23:00:00'), day, stations), /hour/);
  assert.throws(() => parseObsdl(altered(',12,8,1,89,', ',12,8,89,'), day, stations), /row width/);
});
