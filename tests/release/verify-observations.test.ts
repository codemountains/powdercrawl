import assert from 'node:assert/strict';
import test from 'node:test';
import { compareSnapshots, dailyWindow, verifyFreshness } from '../../scripts/release/verify-observations.mjs';

const ctx = {
  check(label: string, expected: unknown, actual: unknown) {
    assert.deepEqual(actual, expected, label);
  },
  blocked(reason: string) {
    throw new Error('BLOCKED: ' + reason);
  },
  evidence() {},
};

function sample(source: string, observedAt: string, value: number | null) {
  return {
    source,
    rows: [
      { observedAt, readings: { snowDepth: { state: value === null ? 'missing' : 'observed', value, unit: 'cm' } } },
    ],
  };
}

const before = '2026-12-01T10:00:00.000Z';
const after = '2026-12-01T11:00:00.000Z';

test('refetch the comparison set after publication even if the numeric value did not change', async () => {
  const attempts: number[] = [];
  await compareSnapshots(ctx, (attempt: number) => {
    attempts.push(attempt);
    return [sample('HTML', attempt === 1 ? before : after, 0), sample('Markdown', after, 0)];
  });
  assert.deepEqual(attempts, [1, 2]);
});

test('the second acquisition blocks for incompatible windows and fails for missing rendered as zero', async () => {
  await assert.rejects(
    compareSnapshots(ctx, () => [sample('HTML', before, 0), sample('Markdown', after, 0)]),
    /BLOCKED: No common observation window/,
  );
  await assert.rejects(
    compareSnapshots(ctx, () => [sample('MCP', after, null), sample('HTML', after, 0)]),
    { name: 'AssertionError' },
  );
});

test('daily freshness allows the prior reporting day until the morning collection retries finish', () => {
  assert.deepEqual(dailyWindow(Date.parse('2026-12-07T05:59:59+09:00')), {
    earliest: '2026-12-05',
    latest: '2026-12-06',
  });
  assert.deepEqual(dailyWindow(Date.parse('2026-12-07T06:00:00+09:00')), {
    earliest: '2026-12-06',
    latest: '2026-12-06',
  });
});

test('fresh HTTP and publication times cannot stand in for a numeric observation', async () => {
  const origin = 'https://staging.example';
  const station = origin + '/en/stations/48141';
  const missing = { state: 'missing', value: null, unit: 'cm' };
  const current = new Date().toISOString();
  const sampleTime = { start: Date.parse(current), end: Date.parse(current) };
  const observation = {
    snowDepth: missing,
    snowfall1h: { ...missing, observedAt: current },
    precipitationPeriods: [],
    observedAt: current,
    fetchedAt: current,
    publishedAt: current,
  };
  const run = () =>
    verifyFreshness({
      ...ctx,
      origin,
      shared: {
        sampledAt: { latest: sampleTime, daily: sampleTime, statistics: sampleTime },
        latest: { url: station, observation },
        daily: { url: station + '/daily?days=2' },
        statistics: { url: station + '/statistics?hours=3' },
      },
      request: async () => new Response(null, { headers: { 'X-Robots-Tag': 'noindex, follow', date: current } }),
    });
  await assert.rejects(run, /BLOCKED: No numeric hourly/);
  Object.assign(observation, {
    snowDepth: { state: 'observed', value: 0, unit: 'cm' },
    observedAt: '2000-01-01T00:00:00.000Z',
  });
  await assert.rejects(run, /two-hour comparison window/);
});

test('reuse the MCP sampling interval at JST publication boundaries, even when verification finishes later', async () => {
  const origin = 'https://staging.example';
  const station = origin + '/en/stations/48141';
  const numeric = { state: 'observed', value: 0, unit: 'cm' };
  const observedAt = '2026-12-06T19:00:00.000Z'; // 04:00 JST on December 7.
  const six = Date.parse('2026-12-07T06:00:00+09:00');
  const across = (boundary: number) => ({ start: boundary - 1000, end: boundary + 1000 });
  await verifyFreshness({
    ...ctx,
    origin,
    shared: {
      sampledAt: { latest: across(six), daily: across(six), statistics: across(six - 5 * 60_000) },
      latest: {
        url: station,
        observation: {
          observedAt,
          snowDepth: numeric,
          snowfall1h: { ...numeric, observedAt },
          precipitationPeriods: [],
        },
      },
      daily: {
        url: station + '/daily?days=2',
        observations: [{ date: '2026-12-05', observedAt: '2026-12-05T15:00:00.000Z', snowDepthMax: numeric }],
      },
      statistics: {
        url: station + '/statistics?hours=3',
        start: '2026-12-06T17:00:00.000Z',
        end: observedAt,
        lastValidObservedAt: observedAt,
        snowDepth: { validCount: 1, expectedCount: 3, mean: 0 },
      },
    },
    request: async () => new Response(null, { headers: { 'X-Robots-Tag': 'noindex, follow' } }),
  });
});
