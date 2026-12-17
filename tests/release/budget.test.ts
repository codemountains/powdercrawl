import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { releaseBudget } from '../../scripts/release/budget.mjs';

const example = () =>
  JSON.parse(readFileSync(new URL('../../scripts/release/budget.example.json', import.meta.url), 'utf8'));

test('5,000 uncached queries include session traffic, non-query work and other account usage', () => {
  const report = releaseBudget(example());
  const { normalDay, recoveryDay } = report;
  assert.equal(normalDay.usageAt5000.workerRequestsPerDay.projected, 21_200);
  assert.equal(normalDay.usageAt5000.d1RowsReadPerDay.projected, 2_956_000);
  assert.equal(recoveryDay.usageAt5000.d1RowsReadPerDay.projected, 2_976_000);
  assert.equal(recoveryDay.usageAt5000.d1RowsWrittenPerDay.projected, 31_000);
  assert.equal(normalDay.usageAt5000.r2ClassAPer30Days.projected, 200 * 27 + 230 * 3 + 10_000);
  assert.equal(normalDay.usageAt5000.r2ClassBPer30Days.projected, 250 * 27 + 290 * 3 + 100_000);
  assert.equal(normalDay.usageAt5000.r2GBMonths.projected, 1.5);
  assert.equal(normalDay.usageAt5000.d1AccountBytes.projected, 100_000_000);
  assert.deepEqual(normalDay.at80Percent.limitingResources, ['d1RowsReadPerDay']);
  assert.equal(normalDay.at80Percent.maxQueriesPerDayAtMix, Math.floor(3_850_000 / 2806) * 5);
  assert.equal(normalDay.atFullLimit.maxQueriesPerDayAtMix, Math.floor(4_850_000 / 2806) * 5);
  assert.ok(normalDay.within80Percent && recoveryDay.within80Percent);
});

test('threshold includes exact equality and reports fixed costs that already exceed it', () => {
  const input = example();
  input.otherAccountUsage.workerRequestsPerDay = 59_800;
  input.recoveryDay.d1RowsWritten = 79_000;
  const { normalDay, recoveryDay } = releaseBudget(input);
  assert.equal(normalDay.within80Percent, true);
  assert.deepEqual(normalDay.at80Percent, {
    baselineFits: true,
    maxQueriesPerDayAtMix: 5000,
    limitingResources: ['workerRequestsPerDay'],
  });
  assert.deepEqual(recoveryDay.at80Percent, {
    baselineFits: false,
    maxQueriesPerDayAtMix: 0,
    limitingResources: ['d1RowsWrittenPerDay'],
  });
  assert.equal(recoveryDay.within80Percent, false);
  assert.equal(recoveryDay.atFullLimit.baselineFits, true);

  input.otherAccountUsage.r2GBMonths = 10;
  assert.deepEqual(releaseBudget(input).normalDay.atFullLimit.limitingResources, ['r2GBMonths']);
});

test('missing measurements, non-numeric costs and time ranges cannot silently become zero', () => {
  const input = example();
  const invalid = [
    ['recoveryDaysIn30Days', 31],
    ['normalDay', { ...input.normalDay, d1RowsWritten: '25000' }],
    ['otherAccountUsage', { ...input.otherAccountUsage, r2GBMonths: null }],
    ['queries', { ...input.queries, history: { maxUncachedRowsRead: 10 } }],
  ];
  for (const [key, value] of invalid) assert.throws(() => releaseBudget({ ...input, [key]: value }));
});

test('the upper-air budget stresses both resources without changing the surface mix', () => {
  const input = example();
  input.queries.upperAirHistory.workerRequestsPerQuery = 6;
  input.queries.upperAirObservations.maxUncachedRowsRead = 769;
  const out = releaseBudget(input);
  assert.equal(out.normalDay.usageAt5000.d1RowsReadPerDay.projected, 2_956_000);
  assert.equal(out.upperAir.normalDay.usageAt5000.workerRequestsPerDay.projected, 31_200);
  assert.equal(out.upperAir.normalDay.usageAt5000.d1RowsReadPerDay.projected, 3_995_000);
  assert.ok(out.upperAir.normalDay.within80Percent);
  assert.equal(out.upperAir.recoveryDay.within80Percent, false);
  delete input.queries.upperAirHistory;
  assert.throws(() => releaseBudget(input));
});
