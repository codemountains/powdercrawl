import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const queries = [
  'search',
  'latest',
  'history',
  'dailyHistory',
  'rankings',
  'nearby',
  'compare',
  'statistics',
  'searchObservations',
  'snowfallTotals',
  'upperAirObservations',
  'upperAirHistory',
];
const protocols = ['initialize', 'notifications/initialized', 'tools/list', 'stream'];
const dailyCron = '15,25,35,45 0-4,10,16,20,22-23 * * *';
const cronOperations = new Map([
  ['55 * * * *', 'hourly'],
  ['0,5,10 * * * *', 'retry'],
  ['0,5,10,55 * * * *', 'hourly_or_retry'],
  ['15,25,35,45 0-3,20-23 * * *', 'season_or_daily'],
  ['0,5,10,53,55 * * * *', 'hourly_or_retry'],
  [dailyCron, 'daily'],
  ['20,30,40,50 * * * *', 'backfill_or_correction'],
  ['7,20,27,30,40,47,50,54 * * * *', 'snowfall_or_csv_recovery'],
  ['17 18 * * *', 'expire'],
  ['1-56/5 * * * *', 'upper_air'],
  // Historical traces from before the hourly AMeDAS map replaced the historical CSV.
  ['3 18,20 * * *', 'obsdl'],
  ['13 18,20 * * *', 'obsdl'],
  // Historical traces from before station master updates moved to GitHub Actions.
  ['32 18 * * SUN', 'station_master'],
]);
const ingestOperations = [
  'hourly',
  'retry',
  'backfill',
  'correction',
  'expire',
  'daily',
  'daily_precipitation',
  'season',
  'hourly_snowfall',
  'upper_air',
  'obsdl',
];
const scheduledOperations = [...ingestOperations, 'station_master'];
const upperAirEvents = new Set([
  'upper_air.coverage',
  'upper_air.list',
  'upper_air.published',
  'upper_air.object',
  'upper_air.cache',
  'upper_air.no_reports',
]);
const counters = ['rowsRead', 'rowsWritten', 'r2Gets', 'r2Puts', 'bytesStored'];
const usageLogNames = new Set([
  ...scheduledOperations,
  'web.cache_revision',
  'mcp.cache_hit',
  ...[...queries, 'region', 'regions', 'snowAreas', 'stationIds'].map((name) => 'query.' + name),
]);
const emptyUsage = () => Object.fromEntries(counters.map((key) => [key, 0]));
const nonnegative = (value) => Number.isFinite(value) && value >= 0;

// Keep credentials, headers, URLs and arbitrary log text out of error messages and output.
async function* records(path, label) {
  const input = createReadStream(path);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let lineNumber = 0;
  let pretty = '';
  try {
    for await (const line of lines) {
      lineNumber++;
      if (!line.trim()) continue;
      // Wrangler also prints pretty JSON, with the outer closing brace at column zero.
      if (pretty || line.trim() === '{') {
        pretty += line + '\n';
        if (line.trimEnd() !== '}') continue;
      }
      let row;
      try {
        row = JSON.parse(pretty || line);
      } catch {
        /* report the location only */
      }
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error(`Invalid ${label} record at line ${lineNumber}.`);
      }
      pretty = '';
      yield row;
    }
    if (pretty) throw new Error(`Incomplete ${label} record at line ${lineNumber}.`);
  } finally {
    lines.close();
    input.destroy();
  }
}

function rayId(input) {
  return typeof input === 'string'
    ? input
        .trim()
        .match(/^([0-9a-f]+)(?:-[a-z0-9]+)?$/i)?.[1]
        .toLowerCase()
    : undefined;
}

function readProbe(row) {
  const query = queries.includes(row.operation);
  const cacheKnown = ['hit', 'miss', 'bypass'].includes(row.cache);
  const web =
    row.surface === 'web' &&
    ['html', 'markdown'].includes(row.format) &&
    (cacheKnown || (row.cache === null && row.ok === false)) &&
    query;
  const mcp =
    row.surface === 'mcp' && row.format === 'mcp' && row.cache === null && (query || protocols.includes(row.operation));
  const language = ['ja', 'en'].includes(row.lang) || (mcp && !query && row.lang === null);
  if (!(web || mcp) || !language || typeof row.ok !== 'boolean') throw new Error('Invalid probe dimensions or result.');
  const optionalStream = mcp && row.operation === 'stream' && row.method === 'GET' && row.status === 405 && row.ok;
  return {
    ray: rayId(row.rayId),
    ok: row.ok,
    optionalStream,
    elapsedMs: row.elapsedMs,
    group: { kind: 'http', operation: row.operation, lang: row.lang, format: row.format, cache: row.cache },
  };
}

function readTrace(trace) {
  const event = trace.event ?? trace.Event;
  if (['overload', 'overload-stop'].includes(event?.type)) return null;
  const type = trace.EventType ?? trace.eventType;
  const cron = event?.cron ?? event?.Cron;
  const request = event?.request ?? event?.Request;
  const kind = cron || type === 'scheduled' ? 'cron' : request || type === 'fetch' ? 'http' : 'other';
  const headers = request?.headers ?? request?.Headers ?? {};
  const header = Object.entries(headers).find(([key]) => key.toLowerCase() === 'cf-ray')?.[1];
  const ray = rayId(event?.RayID ?? event?.rayId ?? header);
  const entries = trace.logs ?? trace.Logs;
  const logs = [];
  const upperAir = [];
  let intact = Array.isArray(entries) && !(trace.truncated || trace.Truncated);
  for (const entry of Array.isArray(entries) ? entries : []) {
    const message = entry?.message ?? entry?.Message;
    for (let value of Array.isArray(message) ? message : [message]) {
      if (typeof value === 'string') {
        if (value.includes('<<<Logpush:')) intact = false;
        try {
          value = JSON.parse(value);
        } catch {
          continue;
        }
      }
      if (usageLogNames.has(value?.operation)) logs.push(value);
      if (upperAirEvents.has(value?.operation)) upperAir.push(value);
    }
  }
  const time = trace.eventTimestamp ?? trace.EventTimestampMs;
  const date = new Date(nonnegative(time) ? time : NaN);
  const scheduledHour = new Date(event?.scheduledTime ?? event?.ScheduledTime ?? time).getUTCHours();
  const response = event?.response ?? event?.Response;
  const status = response?.status ?? response?.Status;
  const exceptions = trace.exceptions ?? trace.Exceptions;
  const outcome = trace.outcome ?? trace.Outcome;
  return {
    kind,
    ray,
    cron,
    scheduledHour,
    scheduledTime: event?.scheduledTime ?? event?.ScheduledTime ?? time,
    upperAir,
    logs,
    intact,
    outcome,
    status,
    date: Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null,
    failed:
      (outcome && outcome !== 'ok' && outcome !== 'unknown') ||
      exceptions?.length > 0 ||
      logs.some((log) => log.outcome === 'failed'),
    cpu: trace.cpuTime ?? trace.cpuTimeMs ?? trace.CPUTimeMs,
    wall: trace.wallTime ?? trace.wallTimeMs ?? trace.WallTimeMs,
  };
}

function groupFor(trace, probe) {
  if (probe) return probe.group;
  const label = { kind: trace.kind, operation: 'unclassified', lang: null, format: null, cache: null };
  if (trace.kind !== 'cron') return label;
  const jobs = trace.logs.filter((item) => scheduledOperations.includes(item.operation));
  const log = jobs[0];
  const hasSeason = jobs.some((item) => item.operation === 'season');
  const joint =
    (trace.cron === dailyCron && ([4, 10, 16, 20].includes(trace.scheduledHour) || hasSeason)) ||
    (hasSeason && jobs.some((item) => item.operation === 'daily'));
  const operation = joint
    ? 'daily_and_season'
    : jobs.some((item) => item.operation === 'daily')
      ? 'daily'
      : (log?.operation ?? cronOperations.get(trace.cron) ?? 'unknown');
  let activity = 'unknown';
  if (trace.failed) activity = 'failed';
  else if (log && trace.outcome === 'ok') {
    if (operation === 'station_master' && nonnegative(log.rowsWritten))
      activity = log.rowsWritten ? 'updated' : 'unchanged';
    else if (operation === 'expire') activity = 'active';
    else if (operation === 'upper_air' && trace.upperAir.some((row) => row.restored || row.attempts > 1))
      activity = 'recovery';
    else if (
      operation === 'upper_air' &&
      (log.files || trace.upperAir.some((row) => row.operation === 'upper_air.object'))
    )
      activity = 'active';
    else if (jobs.some((job) => job.stations > 0)) activity = 'active';
    else if (operation === 'upper_air' && log.fetches > 0) activity = 'poll';
    else if (
      (!joint || (hasSeason && jobs.some((job) => job.operation === 'daily'))) &&
      jobs.every((job) => job.stations === 0)
    )
      activity = 'idle';
  }
  return { ...label, operation, activity };
}

function measuredUsage(trace, group) {
  const { logs } = trace;
  const usage = emptyUsage();
  let complete = trace.intact;
  for (const log of logs) {
    if (log.usageComplete === false) complete = false;
    for (const key of counters) {
      // Read-only HTTP queries log their D1 cost. Scheduled jobs report all counters.
      if (key !== 'rowsRead' && key !== 'rowsWritten' && !scheduledOperations.includes(log.operation)) continue;
      const amount = log[key];
      if (Number.isSafeInteger(amount) && amount >= 0) usage[key] += amount;
      else complete = false;
    }
  }
  const has = (operation) => logs.some((log) => log.operation === operation);
  if (group.kind === 'cron') {
    complete &&= group.operation === 'daily_and_season' ? has('daily') && has('season') : has(group.operation);
  } else if (queries.includes(group.operation)) {
    // MCP responses carry no cache header. Every tool call reads the cache generation,
    // and an edge answer logs mcp.cache_hit in place of its query.
    const mcp = group.format === 'mcp';
    if (group.cache === 'hit' || group.cache === 'miss' || mcp) complete &&= has('web.cache_revision');
    if (group.cache !== 'hit' && !(mcp && has('mcp.cache_hit'))) complete &&= has('query.' + group.operation);
  } else {
    // Protocol-only MCP requests perform no data queries.
    complete &&= protocols.includes(group.operation);
  }
  return { usage, complete };
}

function distribution(values) {
  values.sort((a, b) => a - b);
  const n = values.length;
  return {
    samples: n,
    median: n ? (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2 : null,
    p95: n ? values[Math.ceil(n * 0.95) - 1] : null,
    max: n ? values[n - 1] : null,
  };
}

function newTotals() {
  return { samples: 0, usageSamples: 0, usage: emptyUsage() };
}

function addUsage(target, measured) {
  target.samples++;
  if (measured.complete) target.usageSamples++;
  for (const key of counters) target.usage[key] += measured.usage[key];
}

// Diagnostics are kept separate from the one billable usage row per Cron.
// Use the latest snapshot per cycle, even when Logs returns traces newest first.
function upperAirSummary(traces) {
  const cycles = new Map();
  const publications = [];
  const backlog = [];
  const listed = [];
  const failures = { cache: 0, failed: 0, quarantined: 0, expired: 0, noReports: 0 };
  for (const { upperAir, scheduledTime } of traces) {
    let pending;
    for (const row of upperAir) {
      switch (row.operation) {
        case 'upper_air.list':
          if (nonnegative(row.items)) listed.push(row.items);
          break;
        case 'upper_air.coverage': {
          if (nonnegative(row.backlog)) pending = row.backlog;
          if (
            ![row.referenceAt, row.receivedStations, row.reportedLevels, row.temperatureLevels, scheduledTime].every(
              nonnegative,
            )
          )
            break;
          if (cycles.get(row.referenceAt)?.measuredAt >= scheduledTime) break;
          const { referenceAt, receivedStations, reportedLevels, temperatureLevels } = row;
          cycles.set(referenceAt, {
            referenceAt,
            measuredAt: scheduledTime,
            receivedStations,
            reportedLevels,
            temperatureLevels,
          });
          break;
        }
        case 'upper_air.published':
          publications.push(row);
          break;
        case 'upper_air.cache':
          failures.cache++;
          break;
        case 'upper_air.no_reports':
          failures.noReports++;
          break;
        case 'upper_air.object':
          if (['failed', 'quarantined', 'expired'].includes(row.state)) failures[row.state]++;
          break;
      }
    }
    if (pending !== undefined) backlog.push(pending);
  }
  const delivery = (rows) => ({
    publications: rows.length,
    cacheLagMs: distribution(rows.map((row) => row.cacheLagMs).filter(nonnegative)),
    detectionLagMs: distribution(rows.map((row) => row.detectionLagMs).filter(nonnegative)),
    processingLagMs: distribution(rows.map((row) => row.processingLagMs).filter(nonnegative)),
  });
  // A delayed run is still measured against the interval in which the object arrived.
  const timed = publications.filter((row) => nonnegative(row.cacheModifiedAt));
  const peak = (row) => new Date(row.cacheModifiedAt).getUTCHours() % 12 < 3;
  return {
    cycles: [...cycles.values()].sort((a, b) => a.referenceAt - b.referenceAt),
    listed: distribution(listed),
    backlog: distribution(backlog),
    failures,
    corrections: publications.filter((row) => row.correction).length,
    restored: publications.filter((row) => row.restored).length,
    recovery: delivery(publications.filter((row) => row.restored || row.attempts > 1)),
    peak: delivery(timed.filter(peak)),
    other: delivery(timed.filter((row) => !peak(row))),
    unclassified: publications.length - timed.length,
  };
}

export async function releaseReport(traceRecords, probeRecords) {
  const probes = [];
  const byRay = new Map();
  const rayCounts = new Map();
  const traces = [];
  let samplingWarnings = 0;
  for await (const row of probeRecords) {
    const probe = readProbe(row);
    probes.push(probe);
    if (probe.ray) byRay.set(probe.ray, byRay.has(probe.ray) ? null : probe);
  }
  for await (const row of traceRecords) {
    const trace = readTrace(row);
    if (!trace) {
      samplingWarnings++;
      continue;
    }
    if (trace.kind === 'http' && trace.ray) rayCounts.set(trace.ray, (rayCounts.get(trace.ray) ?? 0) + 1);
    traces.push(trace);
  }
  const coverage = {
    traces: traces.length,
    probes: probes.length,
    matchedProbes: 0,
    unmatchedProbes: probes.length,
    failedProbes: probes.filter((probe) => !probe.ok).length,
    unmatchedHttpTraces: 0,
    missingCpuTimes: 0,
    missingWallTimes: 0,
    unknownOutcomes: 0,
    incompleteUsage: 0,
    undatedCronTraces: 0,
    samplingWarnings,
  };
  const groups = new Map();
  const days = new Map();
  for (const trace of traces) {
    const probe = trace.kind === 'http' && rayCounts.get(trace.ray) === 1 ? byRay.get(trace.ray) : null;
    if (probe) {
      coverage.matchedProbes++;
      coverage.unmatchedProbes--;
    } else if (trace.kind === 'http') coverage.unmatchedHttpTraces++;
    const group = groupFor(trace, probe);
    const key = JSON.stringify(group);
    if (!groups.has(key))
      groups.set(key, {
        ...group,
        ...newTotals(),
        failures: 0,
        unknownOutcomes: 0,
        cpuLimitFailures: 0,
        maxRowsReadPerRequest: null,
        cpuMs: [],
        wallMs: [],
        probeElapsedMs: [],
      });
    const item = groups.get(key);
    const unknown = !trace.outcome || trace.outcome === 'unknown';
    const unexpectedStatus = trace.status >= 400 && !(trace.status === 405 && probe?.optionalStream);
    const failed = trace.failed || unexpectedStatus || probe?.ok === false;
    const measured = measuredUsage(trace, group);
    addUsage(item, measured);
    if (failed) item.failures++;
    if (unknown) {
      item.unknownOutcomes++;
      coverage.unknownOutcomes++;
    }
    if (trace.outcome === 'exceededCpu') item.cpuLimitFailures++;
    if (nonnegative(trace.cpu)) item.cpuMs.push(trace.cpu);
    else coverage.missingCpuTimes++;
    if (nonnegative(trace.wall)) item.wallMs.push(trace.wall);
    else coverage.missingWallTimes++;
    if (probe && nonnegative(probe.elapsedMs)) item.probeElapsedMs.push(probe.elapsedMs);
    if (!measured.complete) coverage.incompleteUsage++;
    if (probe && !failed && !unknown && measured.complete) {
      item.maxRowsReadPerRequest = Math.max(item.maxRowsReadPerRequest ?? 0, measured.usage.rowsRead);
    }
    if (trace.kind === 'cron') {
      if (!trace.date) {
        coverage.undatedCronTraces++;
        continue;
      }
      if (!days.has(trace.date)) days.set(trace.date, { date: trace.date, ...newTotals(), loggedJobs: {} });
      const day = days.get(trace.date);
      addUsage(day, measured);
      for (const { operation } of trace.logs) {
        if (scheduledOperations.includes(operation)) day.loggedJobs[operation] = (day.loggedJobs[operation] ?? 0) + 1;
      }
    }
  }
  return {
    coverage,
    upperAir: upperAirSummary(traces),
    groups: [...groups.values()].map((item) => ({
      ...item,
      cpuMs: distribution(item.cpuMs),
      wallMs: distribution(item.wallMs),
      probeElapsedMs: distribution(item.probeElapsedMs),
    })),
    cronDays: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node scripts/release/report.mjs TRACE_NDJSON PROBE_JSONL');
    const report = await releaseReport(records(process.argv[2], 'trace'), records(process.argv[3], 'probe'));
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error.code ? 'Could not read the measurement input.' : error.message);
    process.exitCode = 1;
  }
}
