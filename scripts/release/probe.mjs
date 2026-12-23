import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const cases = [
  { operation: 'search', path: '/stations?q=長野', tool: 'search_stations', args: { query: '長野' } },
  { operation: 'latest', path: '/stations/48141', tool: 'get_latest_observations', args: { station_id: '48141' } },
  {
    operation: 'history',
    path: '/stations/48141/hourly?hours=336',
    tool: 'get_observation_history',
    args: { station_id: '48141', hours: 336 },
  },
  {
    operation: 'dailyHistory',
    path: '/stations/48141/daily?days=30',
    tool: 'get_observation_history',
    args: { station_id: '48141', interval: 'daily', days: 30 },
  },
  { operation: 'rankings', path: '/rankings/snowfall/24h?limit=100', tool: 'get_rankings', args: { limit: 100 } },
  {
    operation: 'nearby',
    path: '/stations/nearby?latitude=36.7&longitude=137.86',
    tool: 'find_nearby_stations',
    args: { latitude: 36.7, longitude: 137.86 },
  },
  {
    operation: 'nearbySnow',
    path: '/observations/nearby-snow?q=白馬岳',
    tool: 'get_nearby_snow',
    args: { query: '白馬岳' },
  },
  {
    operation: 'compare',
    path: '/stations/compare?station_ids=48141,54816&period_hours=3',
    tool: 'compare_stations',
    args: { station_ids: ['48141', '54816'], period_hours: 3 },
  },
  {
    operation: 'statistics',
    path: '/stations/48141/statistics?hours=336',
    tool: 'get_statistics',
    args: { station_id: '48141', hours: 336 },
  },
  {
    operation: 'searchObservations',
    path: '/observations/search?region=nagano&min_snowfall=1&period_hours=3',
    tool: 'search_observations',
    args: { region: 'nagano', min_snowfall: 1, period_hours: 3 },
  },
  { operation: 'snowfallTotals', path: '/observations/snowfall-totals', tool: 'get_snowfall_totals', args: {} },
  { operation: 'upperAirObservations', path: '/upper-air', tool: 'get_upper_air_observations', args: {} },
  {
    operation: 'upperAirHistory',
    path: '/upper-air/47412',
    tool: 'get_upper_air_history',
    args: { wmo_station_id: '47412' },
  },
];

function fail(row, error) {
  row.ok = false;
  row.error = error instanceof Error ? error.message : String(error);
}

export async function runReleaseProbe(base, fetchImpl = fetch, emit = () => {}) {
  const origin = new URL(base);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.href !== origin.origin + '/') {
    throw new Error('Expected an HTTP(S) origin, for example https://powdercrawl.example');
  }
  const rows = [];

  async function request(row, url, init) {
    row.method = init.method;
    row.path = url.pathname + url.search;
    row.startedAt = new Date().toISOString();
    row.status = null;
    row.rayId = null;
    row.cache = null;
    row.ok = false;
    rows.push(row);
    const start = performance.now();
    const timeout = AbortSignal.timeout(30_000);
    try {
      const headers = new Headers(init.headers);
      headers.set('User-Agent', 'powdercrawl-release-probe/1.0');
      const response = await fetchImpl(url, {
        ...init,
        headers,
        redirect: 'manual',
        signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      });
      row.status = response.status;
      row.rayId = response.headers.get('cf-ray')?.split('-')[0].toLowerCase() || null;
      if (row.surface === 'web') row.cache = response.headers.get('x-powdercrawl-cache') ?? 'bypass';
      // Streamable HTTP permits 405 when the optional standalone SSE stream is unsupported.
      row.ok = response.ok || (row.operation === 'stream' && response.status === 405);
      if (!row.ok) fail(row, 'HTTP ' + response.status);
      return response;
    } catch (error) {
      fail(row, error);
      throw error;
    } finally {
      row.elapsedMs = Math.round(performance.now() - start);
    }
  }

  for (const { operation, path } of cases) {
    for (const lang of ['ja', 'en']) {
      const url = new URL((lang === 'en' ? '/en' : '') + path, origin);
      for (const format of ['html', 'markdown']) {
        const accept = 'text/' + format;
        for (const attempt of [1, 2]) {
          const row = { surface: 'web', operation, lang, format, attempt };
          try {
            const response = await request(row, url, { method: 'GET', headers: { accept } });
            const body = await response.text();
            if (
              row.ok &&
              (response.headers.get('content-type')?.split(';')[0] !== accept ||
                response.headers.get('content-language') !== lang ||
                !body.trim())
            ) {
              fail(row, 'Expected a nonempty ' + lang + ' ' + accept + ' response');
            }
            // Repeat cacheable pages to sample hits. Repeating uncached searches
            // would spend the client's request budget before all tools run.
            if (row.ok && row.cache === 'bypass') break;
          } catch (error) {
            fail(row, error);
          }
        }
      }
    }
  }

  const client = new Client(
    { name: 'powdercrawl-release-probe', version: '1.0' },
    { versionNegotiation: { mode: 'legacy' } },
  );
  const pending = new Set();
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', origin), {
    fetch(url, init) {
      const rpc = init.body ? JSON.parse(init.body) : null;
      const probe = cases.find(
        (entry) => entry.tool === rpc?.params?.name && entry.args.interval === rpc.params.arguments?.interval,
      );
      const row = {
        surface: 'mcp',
        operation: probe?.operation ?? rpc?.method ?? 'stream',
        rpcMethod: rpc?.method ?? null,
        format: 'mcp',
        lang: probe ? 'ja' : null,
      };
      const promise = request(row, new URL(url), init);
      pending.add(promise);
      promise.then(
        () => pending.delete(promise),
        () => pending.delete(promise),
      );
      return promise;
    },
  });
  // HTTP 200 can carry a JSON-RPC error or a tool failure. Associate the SDK's
  // verdict with its HTTP row, leaving a concurrent optional GET independent.
  async function step(work) {
    const before = rows.length;
    try {
      await work();
      return true;
    } catch (error) {
      const row = rows.slice(before).findLast((entry) => entry.method === 'POST');
      if (!row) throw error;
      fail(row, error);
      return false;
    }
  }
  try {
    if (await step(() => client.connect(transport))) {
      await step(async () => {
        const { tools } = await client.listTools();
        if (!cases.every((entry) => tools.some((tool) => tool.name === entry.tool))) {
          throw new Error('MCP tool list is missing a required tool');
        }
      });
      for (const { tool, args } of cases) {
        await step(async () => {
          const result = await client.callTool({ name: tool, arguments: args });
          if (result.isError || !result.structuredContent)
            throw new Error(tool + ' returned no successful structured result');
        });
      }
    }
  } finally {
    try {
      await client.close();
      await Promise.allSettled(pending);
    } finally {
      for (const row of rows) emit(row);
    }
  }
  return rows;
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node scripts/release/probe.mjs URL');
    const rows = await runReleaseProbe(process.argv[2], fetch, (row) => console.log(JSON.stringify(row)));
    if (rows.some((row) => !row.ok)) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
