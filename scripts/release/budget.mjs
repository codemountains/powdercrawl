import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import plans from '../../infra/cloudflare-plans.json' with { type: 'json' };

// Releases are measured in the environment named by releaseMeasurement, against its plan's daily limits.
const { workers } = plans;
const releasePlan = workers.plans[workers.environments[workers.releaseMeasurement]];
if (releasePlan.workers?.period !== 'day' || releasePlan.d1.period !== 'day') {
  throw new Error(`The release budget needs daily limits, but ${releasePlan.name} has none`);
}

// One five-query batch preserves the release plan's traffic mix exactly.
const mix = { rankings: 2, search: 1, latest: 1, history: 1 };
const batchSize = 5;
const targetQueriesPerDay = 5000;

function number(object, key, { integer = true, min = 0 } = {}) {
  const value = object?.[key];
  if (!Number.isFinite(value) || value < min || (integer && !Number.isSafeInteger(value))) {
    throw new Error(`Missing or invalid ${key} (minimum ${min})`);
  }
  return value;
}

export function releaseBudget(input) {
  if (typeof input?.measurementNote !== 'string' || !input.measurementNote.trim()) {
    throw new Error('Provide measurementNote identifying the source of the inputs');
  }
  const days = number(input, 'recoveryDaysIn30Days');
  if (days > 30) throw new Error('recoveryDaysIn30Days exceeds 30');
  let readsPerBatch = 0;
  let requestsPerBatch = 0;
  for (const [operation, weight] of Object.entries(mix)) {
    const cost = input.queries?.[operation];
    if (!cost) throw new Error(`Missing queries.${operation}`);
    readsPerBatch += weight * number(cost, 'maxUncachedRowsRead');
    // Includes the tool call plus its share of initialization and other MCP requests.
    requestsPerBatch += weight * number(cost, 'workerRequestsPerQuery', { integer: false, min: 1 });
  }

  const other = input.otherAccountUsage;
  const storage = input.powdercrawlStorage;
  const normal = input.normalDay;
  const recovery = input.recoveryDay;
  const monthly = (dailyKey, monthlyKey) =>
    number(normal, dailyKey) * (30 - days) + number(recovery, dailyKey) * days + number(other, monthlyKey);
  const dbBytes = number(storage, 'peakD1Bytes');
  // MB and GB are decimal here. R2 storage is the projected GB-month on the bill.
  const shared = [
    ['d1DatabaseBytes', releasePlan.d1.databaseBytes, dbBytes],
    ['d1AccountBytes', releasePlan.d1.accountBytes, dbBytes + number(other, 'peakD1Bytes')],
    ['r2ClassAPer30Days', 1_000_000, monthly('r2ClassA', 'r2ClassAPer30Days')],
    ['r2ClassBPer30Days', 10_000_000, monthly('r2ClassB', 'r2ClassBPer30Days')],
    [
      'r2GBMonths',
      10,
      number(storage, 'r2GBMonths', { integer: false }) + number(other, 'r2GBMonths', { integer: false }),
    ],
  ];

  function scenario(day, reads = readsPerBatch, requests = requestsPerBatch) {
    // Only Workers requests and D1 reads grow with public read-only queries.
    const resources = [
      [
        'workerRequestsPerDay',
        releasePlan.workers.requests,
        number(day, 'workerRequests') + number(other, 'workerRequestsPerDay'),
        requests,
      ],
      [
        'd1RowsReadPerDay',
        releasePlan.d1.rowsRead,
        number(day, 'd1RowsRead') + number(other, 'd1RowsReadPerDay'),
        reads,
      ],
      [
        'd1RowsWrittenPerDay',
        releasePlan.d1.rowsWritten,
        number(day, 'd1RowsWritten') + number(other, 'd1RowsWrittenPerDay'),
      ],
      ...shared,
    ];
    const usageAt5000 = {};
    function capacity(fraction) {
      let maxQueries = Infinity;
      let limitingResources = [];
      let baselineFits = true;
      for (const [key, limit, baseline, perBatch = 0] of resources) {
        const budget = limit * fraction;
        const headroom = budget - baseline;
        if (headroom < 0) baselineFits = false;
        const queries = headroom < 0 ? 0 : perBatch ? batchSize * Math.floor(headroom / perBatch) : Infinity;
        if (queries < maxQueries) {
          maxQueries = queries;
          limitingResources = [key];
        } else if (queries === maxQueries) {
          limitingResources.push(key);
        }
      }
      return { baselineFits, maxQueriesPerDayAtMix: maxQueries, limitingResources };
    }
    for (const [key, limit, baseline, perBatch = 0] of resources) {
      const projected = baseline + perBatch * (targetQueriesPerDay / batchSize);
      usageAt5000[key] = { projected, limit, percent: (100 * projected) / limit };
    }
    const at80Percent = capacity(0.8);
    return {
      usageAt5000,
      within80Percent: at80Percent.baselineFits && at80Percent.maxQueriesPerDayAtMix >= targetQueriesPerDay,
      at80Percent,
      atFullLimit: capacity(1),
    };
  }

  // Keep the historical mix comparable. Also test an all-upper-air day,
  // taking the larger measured cost for each resource independently.
  const upperCosts = ['upperAirObservations', 'upperAirHistory'].map((name) => input.queries[name]);
  let upperAir = null;
  if (upperCosts.some((cost) => cost !== undefined)) {
    const reads = batchSize * Math.max(...upperCosts.map((cost) => number(cost, 'maxUncachedRowsRead')));
    const requests =
      batchSize *
      Math.max(...upperCosts.map((cost) => number(cost, 'workerRequestsPerQuery', { integer: false, min: 1 })));
    upperAir = { normalDay: scenario(normal, reads, requests), recoveryDay: scenario(recovery, reads, requests) };
  }
  return {
    measurementNote: input.measurementNote,
    targetQueriesPerDay,
    queriesPerBatch: mix,
    upperAir,
    recoveryDaysIn30Days: days,
    normalDay: scenario(normal),
    recoveryDay: scenario(recovery),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node scripts/release/budget.mjs INPUT_JSON');
    const report = releaseBudget(JSON.parse(await readFile(process.argv[2], 'utf8')));
    console.log(JSON.stringify(report, null, 2));
    if (
      [report, report.upperAir].some(
        (result) => result && (!result.normalDay.within80Percent || !result.recoveryDay.within80Percent),
      )
    )
      process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
