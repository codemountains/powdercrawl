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

const bytes = (data: unknown) => new TextEncoder().encode(JSON.stringify(data)).buffer;

test('official AMeDAS map reports measured zero separately from missing and unused elements', async () => {
  const hour = Date.parse('2026-11-30T00:00:00+09:00');
  assert.equal(hourlySnowfallSourceUrl(hour), 'https://www.jma.go.jp/bosai/amedas/data/map/20261130000000.json');
  assert.throws(() => hourlySnowfallSourceUrl(hour + 60_000), /whole observation hour/);
  const fixture = await readFile(new URL('./fixtures/jma/202611300000-amedas.json', import.meta.url));
  const stations = new Set(['48141', '20356', '11001', '11111']);
  const rows = parseHourlySnowfall(Uint8Array.from(fixture).buffer, stations);
  assert.deepEqual(
    [...rows],
    [
      ['48141', { value: 0, quality: 0, state: 'observed' }],
      ['20356', { value: null, quality: 6, state: 'missing' }],
      ['11001', { value: null, quality: null, state: 'not_observed' }],
      ['11111', { value: null, quality: null, state: 'missing' }],
    ],
  );
});

test('map quality flags use the AMeDAS scale and missing readings are never replaced by zeros', () => {
  const station = '48141';
  const parse = (quality: number | null, value: number | null = 2) =>
    parseHourlySnowfall(bytes({ [station]: { snow1h: [value, quality] } }), new Set([station])).get(station);
  for (const quality of [0, 1, 4]) {
    assert.deepEqual(parse(quality), { value: 2, quality, state: 'observed' });
    assert.deepEqual(parse(quality, null), { value: null, quality, state: 'missing' });
  }
  for (const quality of [2, 3, 5, 6]) assert.deepEqual(parse(quality), { value: null, quality, state: 'missing' });
  for (const quality of [7, null]) assert.deepEqual(parse(quality), { value: null, quality, state: 'not_observed' });
});

test('rejects invalid maps and changed tuple schemas but preserves individual station gaps', () => {
  const stations = new Set(['48141']);
  for (const data of [[], {}, { '48141': { snow: [3, 0] } }, { '48141': null }]) {
    assert.throws(() => parseHourlySnowfall(bytes(data), stations));
  }
  for (const tuple of [[1], [-1, 0], [1.5, 0], ['2', 0], [0, 8], [0, '0']]) {
    assert.throws(() => parseHourlySnowfall(bytes({ '48141': { snow1h: tuple } }), stations));
  }
  const partial = { '48141': { snow: [1, 0] }, '11016': { snow1h: [0, 0] } };
  assert.throws(() => parseHourlySnowfall(bytes(partial), stations), /No matching/);
  assert.deepEqual(parseHourlySnowfall(bytes(partial), new Set(['48141', '11016'])).get('48141'), {
    value: null,
    quality: null,
    state: 'missing',
  });
});

test('weather groups preserve a partial station, a calm wind and independent AQC flags', () => {
  const ids = ['48141', '48142', '50066', '14163'];
  const map = {
    '48141': { temp: [-2, 0], windDirection: [0, 0], wind: [0, 0], humidity: [93, 0], sun1h: [0.0, 0] },
    '50066': { temp: [0, 1] },
    '48142': { snow1h: [2, 0] },
    '14163': { temp: [-1, 0], humidity: [null, 6], sun1h: [0.1, 0], weather: [10, 0], visibility: [6250.0, 0] },
  };
  // Stations omit the trailing elements they do not observe.
  assert.deepEqual(JSON.parse(weatherFromMap(map, ids)), {
    '14': { '14163': [-1, 0, null, null, null, null, null, 6, 0.1, 0, 10, 0, 6250, 0] },
    '48': { '48141': [-2, 0, 0, 0, 0, 0, 93, 0, 0, 0] },
    '50': { '50066': [0, 1] },
  });
  assert.throws(() => weatherFromMap({ '48141': { windDirection: [18, 0] } }, ids), /windDirection value/);
  assert.throws(() => weatherFromMap({ '48141': { humidity: [101, 0] } }, ids), /humidity value/);
  assert.throws(() => weatherFromMap({ '48141': { sun1h: [1.1, 0] } }, ids), /sun1h value/);
  assert.throws(() => weatherFromMap({ '48141': { weather: [1.5, 0] } }, ids), /weather value/);
  assert.throws(() => weatherFromMap({ '48141': { temp: [11, 8] } }, ids), /temp quality/);
  assert.throws(() => weatherFromMap({ '48141': { wind: ['bad', 0] } }, ids), /wind value/);
  assert.throws(() => weatherFromMap({}, ids), /No matching/);
});

test('the nationwide map keeps every station weather reading in order', async () => {
  const fixture = await readFile(new URL('./fixtures/jma/202612060700-amedas.json', import.meta.url));
  const map = readStationMap(Uint8Array.from(fixture).buffer);
  const groups = weatherFromMap(map, Object.keys(map));
  // A digest of the stored JSON catches a moved, dropped or added cell at any of the 1,286 stations.
  assert.equal(
    createHash('sha256').update(groups).digest('hex'),
    '9ea86e026c419670e430d99eceb331eca7edbb9b046ced55111c17844b0f9d5b',
  );
  const parsed = JSON.parse(groups);
  assert.deepEqual(parsed['35']['35426'], [6.2, 0, 0, 0, 0, 0, 98, 0, 0, 0, 7, 0, 2760, 0]);
  assert.deepEqual(parsed['50']['50066'], [-2.1, 0, null, null, null, null, 100, 0, null, 5]);
});
