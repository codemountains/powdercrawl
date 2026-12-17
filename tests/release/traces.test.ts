import assert from 'node:assert/strict';
import test from 'node:test';
import { releaseReport } from '../../scripts/release/report.mjs';
import { invocationTrace, readTraces } from '../../scripts/release/traces.mjs';

const window = { script: 'powdercrawl-test', from: 1, to: 2, account: 'account', token: 'test' };
const invocation = {
  $metadata: { id: 'event', type: 'cf-worker-event', requestId: 'invocation', rayId: '1234abcd-NRT', statusCode: 200 },
  $workers: {
    eventType: 'fetch',
    outcome: 'ok',
    cpuTimeMs: 0,
    wallTimeMs: 32,
    event: { request: { headers: { cookie: 'private' } } },
  },
  timestamp: 1,
};
const counter = {
  $metadata: { id: 'log', type: 'cf-worker-log', requestId: 'invocation' },
  source: { message: JSON.stringify({ operation: 'query.history', rowsRead: 676, rowsWritten: 0, detail: 'private' }) },
};
const page = (events, count) => Response.json({ success: true, result: { events: { events, count } } });

test('reassembles an invocation split across Workers Logs pages and only exports measurement fields', async () => {
  const other = Array.from({ length: 999 }, (_, index) => ({ $metadata: { type: 'unrelated', id: String(index) } }));
  const queries = [];
  const traces = await readTraces(window, async (url, init) => {
    assert.ok(new URL(url).pathname.endsWith('/accounts/account/workers/observability/telemetry/query'));
    queries.push(JSON.parse(init.body));
    return queries.length === 1 ? page([...other, counter], 1001) : page([counter, invocation], 1001);
  });
  assert.equal(queries[0].parameters.filters[0].value, window.script);
  assert.equal(queries[1].offset, 'log');
  assert.equal(traces.length, 1);
  assert.equal(traces[0].cpuTime, 0);
  assert.equal(traces[0].wallTime, 32);
  assert.equal(traces[0].event.request.headers['cf-ray'], '1234abcd-NRT');
  assert.deepEqual(traces[0].logs, [{ message: [{ operation: 'query.history', rowsRead: 676, rowsWritten: 0 }] }]);
  assert.ok(!JSON.stringify(traces).includes('private'));
  const report = await releaseReport(traces, [
    {
      rayId: '1234abcd',
      // MCP calls also read the cache generation; an uncached Web request logs only its query.
      surface: 'web',
      format: 'html',
      operation: 'history',
      cache: 'bypass',
      lang: 'ja',
      ok: true,
      elapsedMs: 60,
    },
  ]);
  assert.equal(report.coverage.matchedProbes, 1);
  assert.equal(report.groups[0].cpuMs.p95, 0);
  assert.equal(report.groups[0].maxRowsReadPerRequest, 676);
});

test('preserves cron schedule, failure and unavailable CPU time', () => {
  const cron = invocationTrace([
    {
      ...invocation,
      $workers: {
        eventType: 'scheduled',
        outcome: 'exceededCpu',
        event: { cron: '55 * * * *', scheduledTime: 1 },
      },
    },
  ]);
  assert.equal(cron.event.cron, '55 * * * *');
  assert.equal(cron.outcome, 'exceededCpu');
  assert.equal(cron.cpuTime, undefined);
});

test('detects missing invocations, truncated payloads and incomplete query results', async () => {
  assert.throws(() => invocationTrace([counter]), /Incomplete invocation/);
  assert.throws(() => invocationTrace([{ ...invocation, $workers: { truncated: true } }]), /Incomplete invocation/);
  await assert.rejects(
    readTraces(window, async () => page([invocation], 2)),
    /Partial Workers Logs/,
  );
  await assert.rejects(
    readTraces(window, async () =>
      Response.json({ success: true, result: { statistics: { abr_level: 2 }, events: { events: [invocation] } } }),
    ),
    /sampled/,
  );
});

test('upper-air measurements distinguish polling, publication and recovery without billing diagnostics twice', async () => {
  const referenceAt = Date.UTC(2026, 11, 17);
  const scheduled = (offset, rows, files = 0) =>
    invocationTrace([
      {
        ...invocation,
        timestamp: referenceAt + offset,
        $workers: {
          eventType: 'scheduled',
          event: { cron: '1-56/5 * * * *', scheduledTime: referenceAt + offset },
          outcome: 'ok',
          cpuTimeMs: 4,
          wallTimeMs: 45,
        },
      },
      ...[
        ...rows,
        {
          operation: 'upper_air',
          files,
          stations: files,
          fetches: 4,
          rowsRead: 10,
          rowsWritten: files,
          r2Gets: 0,
          r2Puts: files,
          bytesStored: files * 1024,
        },
      ].map((source) => ({ ...counter, source })),
    ]);
  const published = {
    operation: 'upper_air.published',
    cacheModifiedAt: referenceAt + 3600000,
    cacheLagMs: 185000,
    detectionLagMs: 180000,
    processingLagMs: 5000,
    attempts: 1,
    restored: false,
  };
  const coverage = {
    operation: 'upper_air.coverage',
    referenceAt,
    receivedStations: 1,
    reportedLevels: 3,
    temperatureLevels: 2,
    backlog: 1,
  };
  const traces = [
    scheduled(
      6 * 3600000,
      [
        {
          ...published,
          cacheModifiedAt: referenceAt + 4 * 3600000,
          attempts: 2,
          restored: true,
          correction: true,
          cacheLagMs: 7200000,
        },
        { ...coverage, backlog: 0 },
      ],
      1,
    ),
    scheduled(
      4 * 3600000,
      [published, coverage, { operation: 'upper_air.object', state: 'quarantined', error: 'private' }],
      1,
    ),
    scheduled(60000, [
      { operation: 'upper_air.list', items: 75 },
      { ...coverage, receivedStations: 0, reportedLevels: 0, temperatureLevels: 0, backlog: 8 },
    ]),
  ];
  const report = await releaseReport(traces, []);
  assert.ok(!JSON.stringify(traces).includes('private'));
  assert.equal(report.coverage.incompleteUsage, 0);
  assert.equal(report.cronDays[0].usage.rowsRead, 30);
  assert.deepEqual(
    report.groups.map((g) => g.activity),
    ['recovery', 'active', 'poll'],
  );
  assert.equal(report.upperAir.peak.cacheLagMs.p95, 185000);
  assert.equal(report.upperAir.other.cacheLagMs.p95, 7200000);
  assert.equal(report.upperAir.recovery.cacheLagMs.samples, 1);
  assert.equal(report.upperAir.corrections, 1);
  assert.equal(report.upperAir.restored, 1);
  assert.equal(report.upperAir.failures.quarantined, 1);
  assert.equal(report.upperAir.cycles[0].receivedStations, 1);
  assert.equal(report.upperAir.cycles[0].temperatureLevels, 2);
  assert.equal(report.upperAir.backlog.max, 8);
  assert.equal(report.upperAir.listed.median, 75);
});
