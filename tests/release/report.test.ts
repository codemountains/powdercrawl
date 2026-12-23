import assert from 'node:assert/strict';
import test from 'node:test';
import { releaseReport } from '../../scripts/release/report.mjs';

const query = (rowsRead: number) => ({ operation: 'query.history', rowsRead, rowsWritten: 0 });
const revision = { operation: 'web.cache_revision', rowsRead: 1, rowsWritten: 0 };
const probe = (rayId: string | null, cache = 'miss') => ({
  surface: 'web',
  operation: 'history',
  lang: 'ja',
  format: 'html',
  cache,
  rayId,
  ok: true,
  elapsedMs: 45,
});

test('join tail and Workers Trace Events to probes and count each query and cache revision', async () => {
  const report = await releaseReport(
    [
      {
        event: { request: { headers: { 'CF-Ray': 'abcd', authorization: 'sensitive' } } },
        cpuTime: 0,
        wallTime: 16,
        outcome: 'ok',
        logs: [revision, query(10)].map((value) => ({ message: [JSON.stringify(value)] })),
      },
      {
        Event: { RayID: 'DAFA', Request: { URL: 'https://example.com/sensitive' }, Response: { Status: 200 } },
        CPUTimeMs: 8,
        WallTimeMs: 20,
        Outcome: 'ok',
        Logs: [revision, query(20)].map((value) => ({ Message: [value] })),
      },
      {
        Event: { RayID: 'beef', Request: {} },
        EventType: 'fetch',
        CPUTimeMs: 1,
        WallTimeMs: 3,
        Outcome: 'ok',
        Logs: [{ Message: [JSON.stringify(revision)] }],
      },
    ],
    [probe('ABCD-NRT'), probe('dafa'), probe('beef', 'hit')],
  );
  assert.equal(report.coverage.matchedProbes, 3);
  assert.equal(report.coverage.incompleteUsage, 0);
  assert.equal(report.groups.length, 2);
  const [miss, hit] = report.groups;
  assert.deepEqual(miss.cpuMs, { samples: 2, median: 4, p95: 8, max: 8 });
  assert.deepEqual(miss.wallMs, { samples: 2, median: 18, p95: 20, max: 20 });
  assert.equal(miss.usage.rowsRead, 32);
  assert.equal(miss.usageSamples, 2);
  assert.equal(miss.maxRowsReadPerRequest, 21);
  assert.equal(hit.maxRowsReadPerRequest, 1);
  assert.ok(!JSON.stringify(report).includes('sensitive'));
});

test('a ranking overview miss counts the snow area query with the ranking', async () => {
  const logs = [
    revision,
    { operation: 'query.rankings', rowsRead: 340, rowsWritten: 0 },
    { operation: 'query.snowAreas', rowsRead: 336, rowsWritten: 0 },
  ];
  const report = await releaseReport(
    [
      {
        event: { request: { headers: { 'CF-Ray': 'cafe' } } },
        cpuTime: 2,
        wallTime: 9,
        outcome: 'ok',
        logs: logs.map((value) => ({ message: [JSON.stringify(value)] })),
      },
    ],
    [{ ...probe('cafe'), operation: 'rankings' }],
  );
  assert.equal(report.coverage.incompleteUsage, 0);
  const [miss] = report.groups;
  assert.equal(miss.usage.rowsRead, 677);
  assert.equal(miss.maxRowsReadPerRequest, 677);
});

test('a nearby snow probe counts both station lookup and the observation snapshot', async () => {
  const report = await releaseReport(
    [
      {
        event: { request: { headers: { 'CF-Ray': 'cafe' } } },
        outcome: 'ok',
        logs: [
          revision,
          { operation: 'query.nearby', rowsRead: 41, rowsWritten: 0 },
          { operation: 'query.nearbySnow', rowsRead: 5, rowsWritten: 0 },
        ].map((value) => ({ message: [value] })),
      },
    ],
    [{ ...probe('cafe'), surface: 'mcp', format: 'mcp', cache: null, operation: 'nearbySnow' }],
  );
  assert.equal(report.coverage.incompleteUsage, 0);
  assert.equal(report.groups[0].usage.rowsRead, 47);
});

test('bucket Cron by operation and UTC date and retain partial and failed measurements', async () => {
  const ingest = {
    operation: 'backfill',
    outcome: 'ok',
    stations: 3,
    rowsRead: 12,
    rowsWritten: 4,
    r2Gets: 8,
    r2Puts: 2,
    bytesStored: 64,
  };
  const event = { cron: '7,20,27,30,40,47,50,54 * * * *' };
  const report = await releaseReport(
    [
      {
        event,
        eventTimestamp: Date.parse('2026-11-30T23:10:00Z'),
        logs: [{ message: [ingest] }],
        outcome: 'ok',
        cpuTime: 1,
      },
      {
        Event: { Cron: event.cron },
        EventTimestampMs: Date.parse('2026-12-01T00:20:00Z'),
        Outcome: 'exceededCpu',
        Logs: [],
      },
      { event: { type: 'overload', message: 'sampled' } },
    ],
    [],
  );
  assert.equal(report.coverage.samplingWarnings, 1);
  assert.equal(report.coverage.missingCpuTimes, 1);
  assert.equal(report.coverage.missingWallTimes, 2);
  assert.deepEqual(
    report.cronDays.map(({ date, usageSamples, usage }) => [date, usageSamples, usage.bytesStored]),
    [
      ['2026-11-30', 1, 64],
      ['2026-12-01', 0, 0],
    ],
  );
  const failed = report.groups.find((item) => item.cpuLimitFailures === 1);
  assert.equal(failed.operation, 'snowfall_or_csv_recovery');
  assert.equal(failed.activity, 'failed');
  assert.equal(failed.failures, 1);
  assert.deepEqual(failed.cpuMs, { samples: 0, median: null, p95: null, max: null });
});

test('idle retry checks have their own CPU distribution', async () => {
  const run = (stations: number, cpu: number) => ({
    event: { cron: '0,5,10,53,55 * * * *' },
    outcome: 'ok',
    cpuTime: cpu,
    logs: [
      {
        message: [
          { operation: 'retry', stations, rowsRead: 1, rowsWritten: 0, r2Gets: stations, r2Puts: 0, bytesStored: 0 },
        ],
      },
    ],
  });
  const report = await releaseReport([...Array(20).fill(run(0, 1)), run(336, 12)], []);
  assert.equal(report.coverage.incompleteUsage, 0);
  assert.equal(report.groups.length, 2);
  assert.ok(report.groups.every((group) => group.operation === 'retry'));
  assert.equal(report.groups.find((group) => group.activity === 'active').cpuMs.p95, 12);
  assert.equal(report.groups.find((group) => group.activity === 'idle').cpuMs.p95, 1);
});

test('count each combined daily and season invocation once and flag a missing job log', async () => {
  const cron = '15,25,35,45 0-4,10,16,20,22-23 * * *';
  const run = (hour: number, jobs: string[]) => {
    const scheduledTime = Date.UTC(2026, 11, 2, hour, 15);
    return {
      event: { cron, scheduledTime },
      eventTimestamp: scheduledTime,
      outcome: 'ok',
      cpuTime: 4,
      logs: jobs.map((operation) => ({
        message: [
          {
            operation,
            stations: operation === 'daily' ? 0 : 336,
            rowsRead: 3,
            rowsWritten: 0,
            r2Gets: 0,
            r2Puts: 0,
            bytesStored: 0,
          },
        ],
      })),
    };
  };
  const report = await releaseReport(
    [run(20, ['daily', 'season']), run(4, ['season', 'daily']), run(10, ['daily']), run(23, ['daily'])],
    [],
  );
  const combined = report.groups.find((item) => item.operation === 'daily_and_season' && item.activity === 'active');
  assert.equal(combined.cpuMs.samples, 2);
  assert.equal(combined.usageSamples, 2);
  assert.equal(combined.usage.rowsRead, 12);
  assert.equal(report.coverage.incompleteUsage, 1);
  assert.equal(report.cronDays[0].samples, 4);
  assert.equal(report.cronDays[0].usageSamples, 3);
  assert.equal(report.cronDays[0].usage.rowsRead, 18);
  assert.deepEqual(report.cronDays[0].loggedJobs, { daily: 4, season: 2 });
});

test('count failed Web probes without a response and allow only the expected MCP GET 405', async () => {
  const http = (ray: string) => ({
    event: { request: { headers: { 'cf-ray': ray } }, response: { status: 405 } },
    logs: [],
    outcome: 'ok',
  });
  const stream = {
    surface: 'mcp',
    operation: 'stream',
    format: 'mcp',
    cache: null,
    lang: null,
    method: 'GET',
    ok: true,
    status: 405,
  };
  const report = await releaseReport(
    [http('aa'), http('bb')],
    [
      { ...probe(null), cache: null, ok: false },
      { ...stream, rayId: 'aa' },
      { ...stream, rayId: 'bb', operation: 'tools/list', method: 'POST' },
    ],
  );
  assert.equal(report.coverage.failedProbes, 1);
  assert.equal(report.coverage.unmatchedProbes, 1);
  assert.equal(report.groups.find((group) => group.operation === 'stream').failures, 0);
  assert.equal(report.groups.find((group) => group.operation === 'tools/list').failures, 1);
});

test('exclude ambiguous rays, missing data, and failed observations from per-request estimates', async () => {
  const trace = (ray: string, logs: unknown[] = [], outcome = 'ok') => ({
    event: { request: { headers: { 'cf-ray': ray } } },
    outcome,
    logs: logs.map((value) => ({ message: [value] })),
  });
  const report = await releaseReport(
    [
      trace('aa'),
      trace('aa'),
      trace('bb'),
      trace('cc', [revision]),
      trace('dd', [revision, query(100)]),
      trace('ee', [revision, query(20)], 'unknown'),
    ],
    [probe('aa'), probe('bb'), probe('bb'), probe('cc'), { ...probe('dd'), ok: false }, probe('ee'), probe(null)],
  );
  assert.equal(report.coverage.matchedProbes, 3);
  assert.equal(report.coverage.unmatchedProbes, 4);
  assert.equal(report.coverage.unmatchedHttpTraces, 3);
  assert.equal(report.coverage.failedProbes, 1);
  const group = report.groups.find((item) => item.operation === 'history');
  assert.equal(group.usageSamples, 2);
  assert.equal(group.maxRowsReadPerRequest, null);
  assert.equal(group.unknownOutcomes, 1);
  assert.equal(group.failures, 1);
});

test('MCP tool calls answered by the edge count only the cache generation read', async () => {
  const trace = (ray: string, logs: unknown[]) => ({
    event: { request: { headers: { 'cf-ray': ray } } },
    outcome: 'ok',
    logs: logs.map((value) => ({ message: [value] })),
  });
  const hit = { operation: 'mcp.cache_hit', rowsRead: 0, rowsWritten: 0 };
  const mcp = (rayId: string) => ({ ...probe(rayId), surface: 'mcp', format: 'mcp', cache: null });
  const report = await releaseReport(
    [trace('aa', [revision, hit]), trace('bb', [revision, query(30)]), trace('cc', [query(30)])],
    [mcp('aa'), mcp('bb'), mcp('cc')],
  );
  const [group] = report.groups;
  assert.equal(group.samples, 3);
  assert.equal(group.usageSamples, 2);
  assert.equal(group.usage.rowsRead, 62);
  assert.equal(report.coverage.incompleteUsage, 1);
});
