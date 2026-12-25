import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  hourlySnowfallSourceUrl,
  parseHourlySnowfall,
  readStationMap,
  weatherFromMap,
} from '@powdercrawl/snow-data/jma/hourly-snowfall';
import type { JmaIssue } from '@powdercrawl/snow-data/jma/issues';

const bytes = (data: unknown) => new TextEncoder().encode(JSON.stringify(data)).buffer;

test('official AMeDAS map reports measured zero separately from missing and unused elements', async () => {
  const hour = Date.parse('2026-11-30T00:00:00+09:00');
  assert.equal(hourlySnowfallSourceUrl(hour), 'https://www.jma.go.jp/bosai/amedas/data/map/20261130000000.json');
  assert.throws(() => hourlySnowfallSourceUrl(hour + 60_000), /whole observation hour/);
  const fixture = await readFile(new URL('../fixtures/jma/202611300000-amedas.json', import.meta.url));
  const stations = new Set(['48141', '20356', '11001', '11111']);
  const issues: JmaIssue[] = [];
  const rows = parseHourlySnowfall(Uint8Array.from(fixture).buffer, stations, issues);
  assert.deepEqual(issues, []);
  assert.deepEqual(
    [...rows],
    [
      ['48141', { value: 0, quality: 0, state: 'observed' }],
      ['20356', { value: 0, quality: 6, state: 'missing' }],
      ['11001', { value: 0, quality: null, state: 'not_observed' }],
      ['11111', { value: null, quality: null, state: 'missing' }],
    ],
  );
});

test('snowfall preserves the source value independently of the AMeDAS quality state', () => {
  const station = '48141';
  const parse = (quality: number | null, value: number | null = 2) =>
    parseHourlySnowfall(bytes({ [station]: { snow1h: [value, quality] } }), new Set([station])).get(station);
  for (const quality of [0, 1, 4]) {
    assert.deepEqual(parse(quality), { value: 2, quality, state: 'observed' });
    assert.deepEqual(parse(quality, null), { value: null, quality, state: 'missing' });
  }
  for (const quality of [2, 3, 5, 6]) assert.deepEqual(parse(quality), { value: 2, quality, state: 'missing' });
  for (const quality of [7, null]) assert.deepEqual(parse(quality), { value: 2, quality, state: 'not_observed' });
});

test('rejects invalid maps or no matching tuples but preserves individual station gaps', () => {
  const stations = new Set(['48141']);
  for (const data of [[], {}, { '48141': { snow: [3, 0] } }, { '48141': null }]) {
    assert.throws(() => parseHourlySnowfall(bytes(data), stations));
  }
  for (const tuple of [[1], ['2', 0], [0, '0'], [0, 1.5], [0, Number.MAX_SAFE_INTEGER + 1]]) {
    const issues: JmaIssue[] = [];
    assert.throws(() => parseHourlySnowfall(bytes({ '48141': { snow1h: tuple } }), stations, issues), /No matching/);
    assert.deepEqual(issues, [{ stationId: '48141', element: 'snow1h', reason: 'format', raw: tuple }]);
  }
  const partial = { '48141': { snow: [1, 0] }, '11016': { snow1h: [0, 0] } };
  assert.throws(() => parseHourlySnowfall(bytes(partial), stations), /No matching/);
  assert.deepEqual(parseHourlySnowfall(bytes(partial), new Set(['48141', '11016'])).get('48141'), {
    value: null,
    quality: null,
    state: 'missing',
  });
});

test('snowfall keeps unexpected numbers and isolates malformed readings by station', () => {
  const issues: JmaIssue[] = [];
  const stations = new Set(['11001', '11016', '20356', '48141', '48142']);
  const map = {
    '11001': { snow1h: [-1, 0] },
    '11016': { snow1h: [1.5, 1] },
    '20356': { snow1h: [2, 8] },
    '48141': { snow1h: [3] },
    '48142': { snow1h: [4, 0] },
  };
  assert.deepEqual(
    [...parseHourlySnowfall(bytes(map), stations, issues)],
    [
      ['11001', { value: -1, quality: 0, state: 'observed' }],
      ['11016', { value: 1.5, quality: 1, state: 'observed' }],
      ['20356', { value: 2, quality: 8, state: 'missing' }],
      ['48141', { value: null, quality: null, state: 'missing' }],
      ['48142', { value: 4, quality: 0, state: 'observed' }],
    ],
  );
  assert.deepEqual(issues, [
    { stationId: '11001', element: 'snow1h', reason: 'range', raw: [-1, 0] },
    { stationId: '11016', element: 'snow1h', reason: 'range', raw: [1.5, 1] },
    { stationId: '20356', element: 'snow1h', reason: 'quality', raw: [2, 8] },
    { stationId: '48141', element: 'snow1h', reason: 'format', raw: [3] },
  ]);
});

test('weather groups preserve a partial station, a calm wind and independent AQC flags', () => {
  const ids = ['48141', '48142', '50066', '14163'];
  const map = {
    '48141': { temp: [-2, 0], windDirection: [0, 0], wind: [0, 0], humidity: [93, 0], sun1h: [0.0, 0] },
    '50066': { temp: [0, 1] },
    '48142': { snow1h: [2, 0] },
    '14163': { temp: [-1, 0], humidity: [null, 6], sun1h: [0.1, 0], weather: [10, 0], visibility: [6250.0, 0] },
  };
  assert.deepEqual(JSON.parse(weatherFromMap(map, ids)), {
    '14': { '14163': [-1, 0, null, null, null, null, null, 6, 0.1, 0, 10, 0, 6250, 0] },
    '48': { '48141': [-2, 0, 0, 0, 0, 0, 93, 0, 0, 0] },
    '50': { '50066': [0, 1] },
  });
  assert.throws(() => weatherFromMap({}, ids), /No matching/);
  assert.throws(() => weatherFromMap({ '48141': { wind: ['bad', 0] } }, ids), /No matching/);
});

test('weather reports outliers and unknown quality codes without changing the source pairs', () => {
  const issues: JmaIssue[] = [];
  const map = {
    '48141': {
      temp: [11, 8],
      windDirection: [18, 0],
      wind: [-1, 0],
      humidity: [-1, 0],
      sun1h: [1.1, 0],
      weather: [1.5, 0],
      visibility: [-1, 0],
    },
    '50066': { humidity: [102, 0] },
    '11001': { temp: [0, 0] },
  };
  assert.deepEqual(JSON.parse(weatherFromMap(map, ['48141', '50066', '11001'], issues)), {
    '48': { '48141': [11, 8, 18, 0, -1, 0, -1, 0, 1.1, 0, 1.5, 0, -1, 0] },
    '50': { '50066': [null, null, null, null, null, null, 102, 0] },
    '11': { '11001': [0, 0] },
  });
  assert.deepEqual(issues, [
    { stationId: '48141', element: 'temp', reason: 'quality', raw: [11, 8] },
    { stationId: '48141', element: 'windDirection', reason: 'range', raw: [18, 0] },
    { stationId: '48141', element: 'wind', reason: 'range', raw: [-1, 0] },
    { stationId: '48141', element: 'humidity', reason: 'range', raw: [-1, 0] },
    { stationId: '48141', element: 'sun1h', reason: 'range', raw: [1.1, 0] },
    { stationId: '48141', element: 'weather', reason: 'range', raw: [1.5, 0] },
    { stationId: '48141', element: 'visibility', reason: 'range', raw: [-1, 0] },
    { stationId: '50066', element: 'humidity', reason: 'range', raw: [102, 0] },
  ]);
});

test('new weather codes are preserved with a warning while known missing codes are expected', () => {
  const issues: JmaIssue[] = [];
  for (const code of [30, 31, 9999]) {
    const group = JSON.parse(weatherFromMap({ '48141': { weather: [code, 0] } }, ['48141'], issues));
    assert.deepEqual(group['48']['48141'].slice(-2), [code, 0]);
  }
  assert.deepEqual(issues, [{ stationId: '48141', element: 'weather', reason: 'range', raw: [9999, 0] }]);
});

test('malformed weather cells and rows leave other elements and stations intact', () => {
  const issues: JmaIssue[] = [];
  const map = {
    '48141': { temp: [1, 0], wind: ['bad', 0], humidity: [90, '0'], sun1h: [0.3, 1] },
    '48142': null,
    '11001': { temp: [0, 0] },
  };
  assert.deepEqual(JSON.parse(weatherFromMap(map, ['48141', '48142', '11001'], issues)), {
    '48': { '48141': [1, 0, null, null, null, null, null, null, 0.3, 1] },
    '11': { '11001': [0, 0] },
  });
  assert.deepEqual(issues, [
    { stationId: '48141', element: 'wind', reason: 'format', raw: ['bad', 0] },
    { stationId: '48141', element: 'humidity', reason: 'format', raw: [90, '0'] },
    { stationId: '48142', element: 'row', reason: 'format', raw: null },
  ]);
});

test('the nationwide map keeps every station weather reading in order', async () => {
  const fixture = await readFile(new URL('../fixtures/jma/202612060700-amedas.json', import.meta.url));
  const map = readStationMap(Uint8Array.from(fixture).buffer);
  const issues: JmaIssue[] = [];
  const groups = weatherFromMap(map, Object.keys(map), issues);
  assert.deepEqual(issues, []);
  assert.equal(
    createHash('sha256').update(groups).digest('hex'),
    '9ea86e026c419670e430d99eceb331eca7edbb9b046ced55111c17844b0f9d5b',
  );
  const parsed = JSON.parse(groups);
  assert.deepEqual(parsed['35']['35426'], [6.2, 0, 0, 0, 0, 0, 98, 0, 0, 0, 7, 0, 2760, 0]);
  assert.deepEqual(parsed['50']['50066'], [-2.1, 0, null, null, null, null, 100, 0, null, 5]);
});
