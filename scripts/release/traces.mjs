// Export billing counters and invocation timings from Workers Logs for release-report.
const counterNames = [
  'target',
  'elapsedMs',
  'files',
  'stations',
  'd1Statements',
  'rowsRead',
  'rowsWritten',
  'fetches',
  'r2Gets',
  'r2Puts',
  'bytesStored',
  'dbSize',
  'referenceAt',
  'cacheModifiedAt',
  'items',
  'detectedStations',
  'receivedStations',
  'reportedLevels',
  'temperatureLevels',
  'backlog',
  'cacheLagMs',
  'detectionLagMs',
  'processingLagMs',
  'attempts',
];

function usageMessage(source) {
  let message = source?.operation ? source : (source?.message ?? source);
  if (typeof message === 'string') {
    try {
      message = JSON.parse(message);
    } catch {
      return null;
    }
  }
  if (typeof message?.operation !== 'string') return null;
  const counters = Object.fromEntries(
    counterNames.filter((key) => Number.isFinite(message[key])).map((key) => [key, message[key]]),
  );
  const outcome = ['ok', 'failed'].includes(message.outcome) ? message.outcome : undefined;
  return {
    operation: message.operation,
    ...counters,
    ...(['expired', 'failed', 'quarantined'].includes(message.state) ? { state: message.state } : {}),
    ...(typeof message.restored === 'boolean' ? { restored: message.restored } : {}),
    ...(typeof message.correction === 'boolean' ? { correction: message.correction } : {}),
    ...(outcome ? { outcome } : {}),
    ...(message.usageComplete === false ? { usageComplete: false } : {}),
  };
}

export function invocationTrace(events) {
  const headers = events.filter((row) => row.$metadata.type === 'cf-worker-event');
  if (
    headers.length !== 1 ||
    events.some((row) => row.$workers?.truncated || row.$cloudflare?.truncated || row.source?.$cloudflare?.truncated)
  ) {
    throw new Error('Incomplete invocation in Workers Logs. Check truncation and the selected time window.');
  }
  const { $workers: worker, $metadata: meta, timestamp } = headers[0];
  const logs = events
    .filter((row) => row.$metadata.type === 'cf-worker-log')
    .map((row) => usageMessage(row.source))
    .filter(Boolean)
    .map((message) => ({ message: [message] }));
  let event = {};
  if (worker.eventType === 'fetch') {
    const ray = meta.rayId ?? worker.event?.request?.headers?.['cf-ray'];
    event = {
      request: { headers: { 'cf-ray': ray } },
      response: { status: meta.statusCode ?? worker.event?.response?.status },
    };
  } else if (['cron', 'scheduled'].includes(worker.eventType)) {
    event = { cron: worker.event?.cron ?? meta.trigger, scheduledTime: worker.event?.scheduledTime ?? timestamp };
  }
  return {
    event,
    eventTimestamp: timestamp,
    outcome: worker.outcome,
    cpuTime: worker.cpuTimeMs,
    wallTime: worker.wallTimeMs,
    logs,
  };
}

export async function readTraces({ script, from, to, account, token }, send = fetch) {
  if (!script || !Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
    throw new Error('Expected a Worker name and a time window with FROM earlier than TO.');
  }
  if (!account || !token) throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.');
  const endpoint =
    'https://api.cloudflare.com/client/v4/accounts/' +
    encodeURIComponent(account) +
    '/workers/observability/telemetry/query';
  const limit = 1000;
  const seen = new Set();
  const invocations = new Map();
  const query = {
    queryId: 'powdercrawl-release',
    timeframe: { from, to },
    view: 'events',
    limit,
    dry: true,
    parameters: {
      datasets: ['cloudflare-workers'],
      filters: [{ key: '$metadata.service', operation: 'eq', type: 'string', value: script }],
    },
  };
  for (;;) {
    const response = await send(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(query),
    });
    if (!response.ok) throw new Error('Workers Logs query returned HTTP ' + response.status);
    const { result, success } = await response.json();
    const page = result?.events?.events;
    if (!success || !Array.isArray(page)) throw new Error('Workers Logs query returned no event list.');
    if (result.run?.status && result.run.status !== 'COMPLETED')
      throw new Error('Workers Logs query is incomplete. Retry the export.');
    if (
      result.statistics?.abr_level > 1 ||
      result.events.series?.some((bucket) => bucket.data?.some((point) => (point.sampleInterval ?? point.interval) > 1))
    ) {
      throw new Error('Workers Logs returned sampled data. Check the sampling rate and time window.');
    }
    const before = seen.size;
    for (const row of page) {
      const meta = row.$metadata;
      if (!meta?.id) throw new Error('Workers Logs event is missing its ID.');
      if (seen.has(meta.id)) continue;
      seen.add(meta.id);
      if (!['cf-worker-event', 'cf-worker-log'].includes(meta.type)) continue;
      const request = meta.requestId ?? row.$workers?.requestId;
      if (!request) throw new Error('Workers Logs event is missing its invocation ID.');
      if (!invocations.has(request)) invocations.set(request, []);
      invocations.get(request).push(row);
    }
    const count = result.events.count;
    if (page.length < limit && !(Number.isFinite(count) && seen.size < count)) break;
    if (seen.size === before) throw new Error('Partial Workers Logs result: pagination did not advance.');
    query.offset = page.at(-1).$metadata.id;
    query.offsetDirection = 'next';
  }
  if (!invocations.size) throw new Error('No Worker invocations found for the selected time window.');
  return Array.from(invocations.values(), invocationTrace);
}

if (import.meta.main) {
  const [script, start, end] = process.argv.slice(2);
  try {
    const traces = await readTraces({
      script,
      from: Date.parse(start),
      to: Date.parse(end),
      account: process.env.CLOUDFLARE_ACCOUNT_ID,
      token: process.env.CLOUDFLARE_API_TOKEN,
    });
    for (const trace of traces) console.log(JSON.stringify(trace));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
