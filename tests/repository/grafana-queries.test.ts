import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { clientFamily } from '../../apps/worker/src/observability.ts';
import type { JmaIssue } from '../../packages/snow-data/src/jma/issues.ts';
import { runReleaseProbe } from '../../scripts/release/probe.mjs';
import { runVerification } from '../../scripts/release/verification.mjs';
import { verifyProduction } from '../../scripts/release/verify-production.mjs';
import { database } from '../support/database.ts';

test('Grafana coverage counts eligible stations and station history preserves gaps', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const migrations = new URL('../../migrations/', import.meta.url);
  for (const file of readdirSync(migrations)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    db.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  const query = (name: string) =>
    db.prepare(readFileSync(new URL('../../infra/grafana/queries/' + name + '.sql', import.meta.url), 'utf8'));
  const coverage = query('coverage');
  assert.deepEqual({ ...coverage.get() }, { depth: null, snowfall: null });

  const ids = db
    .prepare('SELECT id FROM stations WHERE is_active=1 AND snow_id IS NOT NULL ORDER BY id LIMIT 4')
    .all()
    .map((row) => String(row.id));
  db.prepare('UPDATE stations SET is_active = (snow_id IS NULL OR id IN (?,?,?,?))').run(...ids);
  const hour = 3_600_000;
  const latest = Math.floor(Date.now() / hour) * hour - hour;
  const add = db.prepare(`INSERT INTO observations
    (station_id, observed_at, snow_depth, snow_depth_quality, snow_depth_status,
     snowfall_24h, snowfall_24h_quality, snowfall_24h_status, extras, fetched_at, published_at)
    VALUES (?,?,?,?,?,?,?,?,'{}',0,0)`);
  add.run(ids[0], latest - 14 * 24 * hour, 1, 8, 'observed', 1, 8, 'observed');
  add.run(ids[0], latest + 2 * hour, 1, 8, 'observed', 1, 8, 'observed');
  assert.deepEqual({ ...coverage.get() }, { depth: null, snowfall: null });
  add.run(ids[0], latest - 2 * hour, 12, 8, 'observed', 3, 8, 'observed');
  add.run(ids[0], latest, 0, 5, 'observed', 3, 4, 'observed');
  add.run(ids[1], latest, null, 8, 'no_phenomenon', null, 0, 'not_observed');
  add.run(ids[2], latest, null, null, 'out_of_season', 0, 8, 'observed');
  const rates = coverage.get()!;
  assert.ok(Math.abs(Number(rates.depth) - 200 / 3) < 1e-8);
  assert.ok(Math.abs(Number(rates.snowfall) - 100 / 3) < 1e-8);

  const history = query('station-history');
  const from = String(latest - 2 * hour);
  const to = String(latest);
  assert.deepEqual(
    history.all(ids[0], from, to).map((row) => [row.time, row.depth, row.snowfall]),
    [
      [latest - 2 * hour, 12, 3],
      [latest - hour, null, null],
      [latest, 0, null],
    ],
  );
  assert.deepEqual(
    history.all(ids[0], String(latest - hour / 2), to).map((row) => row.time),
    [latest],
  );
});

test('Grafana coverage reads stay bounded as older observation hours accumulate', async (t) => {
  const db = await database(t);
  const coverage = db.prepare(
    readFileSync(new URL('../../infra/grafana/queries/coverage.sql', import.meta.url), 'utf8'),
  );
  const seedHour = db.prepare(`INSERT INTO observations
    (station_id, observed_at, snow_depth_status, snowfall_24h_status, extras, fetched_at, published_at)
    SELECT id, ?, 'missing', 'missing', '{}', 0, 0 FROM stations WHERE is_active = 1`);
  const hour = 3_600_000;
  const latest = Math.floor(Date.now() / hour) * hour - hour;
  await seedHour.bind(latest).run();
  const baseline = await coverage.all();
  await db.batch([1, 2, 3, 4].map((offset) => seedHour.bind(latest - offset * hour)));
  const withHistory = await coverage.all();
  assert.deepEqual(withHistory.results, baseline.results);
  assert.ok(
    withHistory.meta.rows_read < 2 * baseline.meta.rows_read,
    `Adding older hours increased reads from ${baseline.meta.rows_read} to ${withHistory.meta.rows_read}`,
  );
});

test('the AMeDAS weather alert measures the newest stored hour and ignores future rows', async (t) => {
  const db = await database(t);
  const sql = readFileSync(new URL('../../infra/grafana/queries/weather-freshness.sql', import.meta.url), 'utf8');
  const age = async () => (await db.prepare(sql).first<{ age_hours: number }>())?.age_hours;
  const store = (hour: number) => db.prepare("INSERT INTO hourly_weather VALUES ('48',?,'{}',0,0)").bind(hour).run();
  const hour = 3_600_000;
  const latest = Math.floor(Date.now() / hour) * hour;
  assert.equal(await age(), undefined);
  await store(latest - 3 * hour);
  await store(latest + hour);
  assert.ok(Number(await age()) > 3);
  await store(latest - hour);
  const current = Number(await age());
  assert.ok(current > 1 && current < 2, String(current));
});

test('the forecast alert counts fractional reservations and clears at UTC midnight before the next request', async (t) => {
  const db = await database(t, (name) => /^00(25|27)_forecast_/.test(name));
  const sql = readFileSync(new URL('../../infra/grafana/queries/forecast-budget.sql', import.meta.url), 'utf8');
  const usage = (limit: number) =>
    db
      .prepare(sql)
      .bind(String(limit), String(limit * 0.75))
      .first<number>('used_pct');
  const set = db.prepare(
    "UPDATE forecast_budget SET minute_at = unixepoch('now', 'start of day') * 1000 + ?1, day_calls = ?2",
  );
  assert.equal(await usage(8000), 0);
  await set.bind(-60000, 7999.4).run();
  assert.equal(await usage(8000), 0);
  await set.bind(0, 6399.9).run();
  assert.equal(await usage(8000), 79.99875);
  await set.bind(0, 6400).run();
  assert.equal(await usage(8000), 80);
  await set.bind(0, 7999.4).run();
  assert.equal(await usage(8000), 99.9925);
  await set.bind(0, 640).run();
  assert.equal(await usage(800), 80);
  await db.prepare('UPDATE forecast_budget SET day_calls = 6000, web_day_calls = 6000').run();
  assert.equal(await usage(8000), 100);
  await db.prepare('DELETE FROM forecast_budget').run();
  assert.equal(await usage(800), null);
});

test('the AI budget alert watches client families the Worker assigns and leaves out every release check', async (t) => {
  const alerts = readFileSync(new URL('../../infra/grafana/alerts.tf', import.meta.url), 'utf8');
  const expr = /ai_limit_log_targets = \{[\s\S]*?expr = "(.*)"/.exec(alerts)![1].replaceAll('\\"', '"');
  const included = /client=~"([^"]*)"/.exec(expr)![1].split('|');
  const excluded = /client!="([^"]*)"/.exec(expr)![1];
  // Shadow overruns are served, so only refusals fire the alert. Loki regex matchers are unanchored and would also match reads-shadow.
  assert.deepEqual(
    [...expr.matchAll(/limit([=!~]+)"([^"]*)"/g)].map((m) => m[1] + m[2]),
    ['=requests', '=reads'],
  );

  const aiAgents = [
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0',
    'openai-mcp/1.0.0',
    'Claude-User (claude-code/2.0; +https://support.anthropic.com/)',
  ];
  assert.deepEqual(new Set(aiAgents.map(clientFamily)), new Set(included));

  const sentFamilies = async (run: (fetch: typeof globalThis.fetch) => Promise<unknown>) => {
    const families = new Set<string>();
    await run(async (_url, init) => {
      families.add(clientFamily(new Headers(init?.headers).get('user-agent')));
      throw new Error('offline');
    }).catch(() => {});
    return [...families];
  };
  const outputDir = await mkdtemp(join(tmpdir(), 'release-agents-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const sha = 'a'.repeat(40);
  const env = {
    STAGING_HOSTNAME: 'powdercrawl-staging.test-account.workers.dev',
    POWDERCRAWL_URL: 'https://powdercrawl-staging.test-account.workers.dev',
    CF_ACCESS_CLIENT_ID: 'test-client',
    CF_ACCESS_CLIENT_SECRET: 'test-secret',
    EXPECTED_RELEASE_SHA: sha,
    EXPECTED_WORKER_VERSION: '12345678-1234-4000-8000-123456789abc',
  };
  const releaseChecks: Record<string, (fetch: typeof globalThis.fetch) => Promise<unknown>> = {
    'probe.mjs': (fetch) => runReleaseProbe('https://powder.example/', fetch),
    'verification.mjs': (fetchImpl) => runVerification({ env, outputDir, gitSha: () => sha, checks: {}, fetchImpl }),
    'verify-production.mjs': (fetch) => verifyProduction(fetch),
  };
  for (const [script, run] of Object.entries(releaseChecks)) {
    assert.deepEqual(await sentFamilies(run), [excluded], script);
  }
});

test('JMA alerts group affected stations, keep partial imports visible and clear on repair', async (t) => {
  const db = await database(t, (name) => name.startsWith('0026'));
  const statement = db.prepare(
    readFileSync(new URL('../../infra/grafana/queries/jma-issues.sql', import.meta.url), 'utf8'),
  );
  const read = async () => (await statement.all()).results;
  const normal = [{ dataset: 'none', reason: 'none', example_station: 'none', stations: 0 }];
  assert.deepEqual(await read(), normal);
  const insert = db.prepare('INSERT INTO jma_issues(dataset,target,detected_at,partial,details) VALUES (?,?,?,?,?)');
  const now = Date.now();
  const ago = now - 3600000;
  const affected = (reason: string) =>
    JSON.stringify(['50066', '48141', '48141'].map((stationId) => ({ stationId, reason })));
  await db.batch([
    insert.bind('weather', now, now, 0, affected('range')),
    insert.bind('weather', ago, ago, 0, affected('quality')),
    insert.bind('daily', ago, ago, 1, affected('format')),
  ]);
  assert.deepEqual(await read(), [
    { dataset: 'daily', reason: 'format', example_station: '48141', stations: 2 },
    { dataset: 'weather', reason: 'range', example_station: '48141', stations: 2 },
  ]);
  await db.prepare('UPDATE jma_issues SET resolved_at=?').bind(now).run();
  assert.deepEqual(await read(), normal);
});

test('JMA alerts leave out humidity above 100% but keep other humidity and station warnings', async (t) => {
  const db = await database(t, (name) => name.startsWith('0026'));
  const statement = db.prepare(
    readFileSync(new URL('../../infra/grafana/queries/jma-issues.sql', import.meta.url), 'utf8'),
  );
  const alerts = async (...issues: JmaIssue[]) => {
    const now = Date.now();
    await db.prepare('DELETE FROM jma_issues').run();
    await db
      .prepare("INSERT INTO jma_issues(dataset,target,detected_at,partial,details) VALUES ('weather',?,?,?,?)")
      .bind(now, now, Number(issues.some((issue) => issue.reason === 'format')), JSON.stringify(issues))
      .run();
    return (await statement.all()).results.map((row) => [row.reason, row.example_station, row.stations]);
  };
  const humid: JmaIssue = { stationId: '50066', element: 'humidity', reason: 'range', raw: [102, 0] };
  assert.deepEqual(await alerts(humid), [['none', 'none', 0]]);
  assert.deepEqual(await alerts(humid, { ...humid, stationId: '48141', raw: [-1, 0] }), [['range', '48141', 1]]);
  assert.deepEqual(await alerts(humid, { ...humid, reason: 'quality', raw: [102, 9] }), [['quality', '50066', 1]]);
  assert.deepEqual(await alerts(humid, { ...humid, reason: 'format', raw: 'x' }), [['format', '50066', 1]]);
  assert.deepEqual(await alerts(humid, { ...humid, element: 'windDirection', raw: [101, 0] }), [['range', '50066', 1]]);
});
