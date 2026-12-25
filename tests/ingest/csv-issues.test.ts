import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dailySnowRows, observationRows, parseCsv, parseDailyCsv } from '@powdercrawl/snow-data/jma/csv';
import type { JmaIssue } from '@powdercrawl/snow-data/jma/issues';
import { parseSeason } from '@powdercrawl/snow-data/jma/season';

const midnight = Date.parse('2026-11-30T00:00:00+09:00');
const day = Date.parse('2026-11-29T00:00:00+09:00');
const stations = new Set(['11016', '48141']);

// Edit the ASCII fields without transcoding the Shift_JIS header and station names.
function fixture(name: string, edit: (row: string[]) => void) {
  const source = readFileSync(new URL('../fixtures/jma/' + name + '.csv', import.meta.url), 'latin1');
  const lines = source
    .trimEnd()
    .split('\r\n')
    .map((line) => {
      const row = line.split(',');
      edit(row);
      return row.join(',');
    });
  return Uint8Array.from(Buffer.from(lines.join('\r\n'), 'latin1')).buffer;
}

test('hourly snow retains unexpected numbers, flags unknown quality and distinguishes malformed depth from no snow', () => {
  const issues: JmaIssue[] = [];
  const bytes = fixture('202611300000-snc', (row) => {
    if (row[0] === '11016') row[9] = '///';
    if (row[0] === '48141') {
      row[9] = '-0.5';
      row[10] = '9';
    }
  });
  const rows = parseCsv('snc', bytes, midnight, stations, issues);
  const [wakkanai, hakuba] = observationRows(stations, [
    { kind: 'snc', rows, fetchedAt: midnight },
    { kind: 'sndall', rows: new Map(), fetchedAt: midnight },
  ]);
  assert.deepEqual(wakkanai.snowDepth, { value: null, quality: 8, state: 'missing' });
  assert.deepEqual(hakuba.snowDepth, { value: -0.5, quality: 9, state: 'missing' });
  assert.deepEqual(issues, [
    { stationId: '11016', element: 'snc.現在の積雪の深さ(cm)', reason: 'format', raw: '///' },
    { stationId: '48141', element: 'snc.現在の積雪の深さ(cm)', reason: 'range', raw: '-0.5' },
    { stationId: '48141', element: 'snc.現在の積雪の深さの品質情報', reason: 'quality', raw: '9' },
  ]);
});

test('known unusable quality retains the measurement without reporting it as observed', () => {
  const issues: JmaIssue[] = [];
  const bytes = fixture('202611300000-snc', (row) => {
    if (row[0] === '11016') row[10] = '2';
  });
  const rows = parseCsv('snc', bytes, midnight, stations, issues);
  const [wakkanai] = observationRows(stations, [
    { kind: 'snc', rows, fetchedAt: midnight },
    { kind: 'sndall', rows: new Map(), fetchedAt: midnight },
  ]);
  assert.deepEqual(wakkanai.snowDepth, { value: 2, quality: 2, state: 'missing' });
  assert.deepEqual(issues, []);
});

test('unfamiliar wind labels are preserved and oversized ones are isolated with their source text', () => {
  const issues: JmaIssue[] = [];
  const long = 'X'.repeat(100_000);
  const bytes = fixture('202611300000-gust', (row) => {
    if (row[0] === '11016') row[11] = 'N';
    if (row[0] === '48141') row[11] = long;
  });
  const rows = parseCsv('gust', bytes, midnight, stations, issues);
  assert.deepEqual(rows.get('11016')?.slice(2, 4), ['N', 8]);
  assert.deepEqual(rows.get('48141')?.slice(2, 4), [null, 8]);
  assert.deepEqual(
    issues.map(({ reason, raw }) => [reason, raw]),
    [
      ['range', 'N'],
      ['format', long],
    ],
  );
});

test('a broken precipitation cell leaves other periods and stations intact', () => {
  const issues: JmaIssue[] = [];
  const bytes = fixture('202611300000-preall', (row) => {
    if (row[0] !== '48141') return;
    row[25] = '9'.repeat(400);
    row[30] = '1.5';
    row[33] = '-1';
  });
  const rows = parseCsv('preall', bytes, midnight, stations, issues);
  assert.deepEqual(rows.get('48141')?.slice(0, 8), [null, 8, 0, null, -1, 8, 0.5, 8]);
  assert.deepEqual(rows.get('11016')?.slice(0, 8), [0, 8, 0, 8, 0, 8, 0.5, 8]);
  assert.deepEqual(
    issues.map((i) => i.reason),
    ['format', 'format', 'range'],
  );
});

test('daily snow keeps range warnings local and rejects a mismatched reporting date', () => {
  const issues: JmaIssue[] = [];
  const bytes = fixture('20261129-mxsnc', (row) => {
    if (row[0] !== '48141') return;
    row[9] = '-2';
    row[11] = '24';
    row[12] = '01';
  });
  const rows = parseDailyCsv('mxsnc', bytes, day, stations, issues);
  assert.deepEqual(rows.get('48141')?.slice(0, 5), [-2, 8, 24, 1, 8]);
  assert.deepEqual(
    issues.map((i) => i.raw),
    ['-2', '01'],
  );
  const daily = dailySnowRows(
    stations,
    { kind: 'mxsnc', rows, fetchedAt: midnight },
    { kind: 'sndall', rows: new Map(), fetchedAt: midnight },
  );
  assert.deepEqual(daily[0].slice(0, 4), ['11016', 3, 8, 'observed']);
  assert.deepEqual(daily[1].slice(0, 4), ['48141', -2, 8, 'observed']);
  assert.throws(() => parseDailyCsv('mxsnc', bytes, midnight, stations), /wrong observation time/);
});

test('duplicate and truncated CSV rows are isolated, but a file without matching rows is rejected', () => {
  const issues: JmaIssue[] = [];
  const bytes = fixture('202611300000-snc', (row) => {
    if (row[0] === '14163') row[0] = '11016';
    if (row[0] === '48141') row.length = 6;
  });
  const rows = parseCsv('snc', bytes, midnight, stations, issues);
  assert.deepEqual([...rows], [['11016', [2, 8, '47401']]]);
  assert.deepEqual(
    issues.map((i) => [i.stationId, i.element, i.reason]),
    [
      ['11016', 'snc.row', 'format'],
      ['48141', 'snc.row', 'format'],
    ],
  );
  assert.throws(() => parseCsv('snc', bytes, midnight, new Set(['48141'])), /no matching stations/);
});

test('season totals accept 24:00 and preserve anomalous readings without trusting unknown quality or invalid periods', () => {
  const issues: JmaIssue[] = [];
  const bytes = fixture('20261129-smsnd', (row) => {
    if (row[0] !== '48141') return;
    row[7] = '24';
    row[8] = '00';
    row[9] = '-1.5';
    row[10] = '6';
  });
  const [wakkanai, hakuba] = parseSeason(bytes, '2026-11-29', stations, issues);
  assert.equal(wakkanai.value, 45);
  assert.deepEqual(hakuba, { stationId: '48141', startDate: '2026-11-01', value: -1.5, quality: 6, state: 'missing' });
  assert.deepEqual(
    issues.map((i) => [i.reason, i.raw]),
    [
      ['range', '-1.5'],
      ['quality', '6'],
    ],
  );
  const wrongPeriod = fixture('20261129-smsnd', (row) => {
    if (row[0] === '48141') row[13] = '30';
  });
  const bad = parseSeason(wrongPeriod, '2026-11-29', stations, issues)[1];
  assert.deepEqual(bad, { stationId: '48141', startDate: null, value: 68, quality: 8, state: 'missing' });
  assert.deepEqual(issues.at(-1), {
    stationId: '48141',
    element: 'smsnd.startDate',
    reason: 'format',
    raw: ['2026', '11', '30'],
  });
  const wrongHour = fixture('20261129-smsnd', (row) => {
    if (row[0] === '48141') row[7] = '12';
  });
  assert.throws(() => parseSeason(wrongHour, '2026-11-29', stations), /wrong observation date/);
});
