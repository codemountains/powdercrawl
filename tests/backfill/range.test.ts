import assert from 'node:assert/strict';
import test from 'node:test';
import { DAY, HOUR } from '@powdercrawl/snow-data/jma/source';
import { planRange } from '../../scripts/backfill/range.ts';

const at = (slot: string) => Date.parse(slot + ':00+09:00');
const now = at('2027-01-01T00:30');

test('hourly plan includes 14 days of JST hours across the year boundary', () => {
  const first = at('2026-12-18T01:00');
  assert.deepEqual(
    planRange('hourly', '2026-12-18T01:00', '2027-01-01T00:00', now),
    Array.from({ length: 336 }, (_, i) => first + i * HOUR),
  );
  assert.deepEqual(planRange('hourly', '2027-01-01T00:00', '2027-01-01T00:00', now), [at('2027-01-01T00:00')]);
  const window = /Supported hourly range is 2026-12-18T01:00 through 2027-01-01T00:00 JST/;
  assert.throws(() => planRange('hourly', '2026-12-18T00:00', '2027-01-01T00:00', now), window);
  assert.throws(() => planRange('hourly', '2026-12-18T00:00', '2027-01-01T00:00', at('2027-01-01T00:00')), window);
  assert.throws(() => planRange('hourly', '2026-12-31T01:00', '2027-01-01T01:00', now), window);
  assert.throws(() => planRange('hourly', '2027-01-01T00:00', '2026-12-31T23:00', now), window);
});

test('AMeDAS plan covers the last seven days of JST hours', () => {
  const first = at('2026-12-25T01:00');
  assert.deepEqual(
    planRange('amedas', '2026-12-25T01:00', '2027-01-01T00:00', now),
    Array.from({ length: 168 }, (_, i) => first + i * HOUR),
  );
  const window = /Supported amedas range is 2026-12-25T01:00 through 2027-01-01T00:00 JST/;
  assert.throws(() => planRange('amedas', '2026-12-25T00:00', '2026-12-25T00:00', now), window);
  assert.throws(() => planRange('amedas', '2026-12-31', '2026-12-31', now), /Invalid amedas date.*YYYY-MM-DDTHH:00/);
});

test('date-based backfills use completed JST dates within the dataset retention window', () => {
  const midnight = at('2028-03-01T00:00');
  const ranges = [
    { dataset: 'daily', first: '2028-01-31', previous: '2028-01-30', days: 30 },
    { dataset: 'predaily', first: '2028-02-23', previous: '2028-02-22', days: 7 },
    { dataset: 'season', first: '2028-02-23', previous: '2028-02-22', days: 7 },
  ];
  for (const { dataset, first, previous, days } of ranges) {
    assert.deepEqual(
      planRange(dataset, first, '2028-02-29', midnight),
      Array.from({ length: days }, (_, i) => midnight - (days - i) * DAY),
    );
    const window = new RegExp(`Supported ${dataset} range is ${first} through 2028-02-29 JST`);
    assert.throws(() => planRange(dataset, previous, first, midnight), window);
    assert.throws(() => planRange(dataset, '2028-02-29', '2028-03-01', midnight), window);
    assert.deepEqual(planRange(dataset, '2028-02-29', '2028-02-29', midnight), [midnight - DAY]);
  }
});

test('rejects missing, malformed and non-calendar input before planning any downloads', () => {
  for (const input of ['', '2026-12-31T24:00', '2026-12-31T12:20', '2026-12-31T1:00', '2027-01-01T00:00Z']) {
    assert.throws(() => planRange('hourly', input, '2027-01-01T00:00', now), /Invalid hourly date.*YYYY-MM-DDTHH:00/);
  }
  for (const input of ['', '2026-02-29', '2026-04-31', '2026-12-31T00:00']) {
    assert.throws(() => planRange('daily', '2026-12-31', input, now), /Invalid daily date.*YYYY-MM-DD/);
  }
  assert.throws(
    () => planRange('weekly', '', '', now),
    /Unknown dataset "weekly".*hourly, daily, predaily, season, amedas or upper-air/,
  );
});

test('upper-air recovery accepts the last fourteen synoptic rounds in JST', () => {
  const slots = planRange('upper-air', '2026-12-25T09:00', '2026-12-31T21:00', now);
  assert.deepEqual(
    slots,
    Array.from({ length: 14 }, (_, i) => at('2026-12-25T09:00') + i * 12 * HOUR),
  );
  assert.deepEqual(planRange('upper-air-wis2', '2026-12-25T09:00', '2026-12-31T21:00', now), slots);
  assert.throws(() => planRange('upper-air-wis2', '2026-12-31T10:00', '2026-12-31T10:00', now), RangeError);
  for (const invalid of ['2026-12-24T21:00', '2026-12-31T10:00', '2027-01-01T09:00'])
    assert.throws(() => planRange('upper-air', invalid, invalid, now), RangeError);
});
