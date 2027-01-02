import { AsyncLocalStorage } from 'node:async_hooks';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { amedas, hourlySnowfallSourceUrl } from '@powdercrawl/snow-data/jma/hourly-snowfall';
import { HOUR, jma, sourceUrl } from '@powdercrawl/snow-data/jma/source';
import { masterSource } from '@powdercrawl/snow-data/stations/master';
import { appEnabled } from '../../apps/worker/src/avalanche/service.ts';

const lang = 'en';
const searchArgs = { query: 'Hakuba', region: 'nagano', lang };
const rankArgs = { region: 'nagano', period_hours: 24, limit: 3, lang };
const hokurikuPrefectures = ['niigata', 'toyama', 'ishikawa', 'fukui'];
const filterArgs = {
  region: 'nagano',
  min_elevation: 500,
  min_snow_depth: 0,
  sort: 'snow_depth',
  period_hours: 3,
  limit: 3,
  lang,
};
const comparisonIds = ['48141', '54816'];
const totalsArgs = { region: 'nagano', limit: 3, lang };
const requestAttempt = new AsyncLocalStorage();
const baseInputs = {
  search_stations: Object.keys(searchArgs),
  list_regions: ['lang'],
  get_latest_observations: ['station_id', 'lang'],
  get_observation_history: ['station_id', 'hours', 'from_jst', 'to_jst', 'elements', 'days', 'interval', 'lang'],
  find_nearby_stations: [
    'latitude',
    'longitude',
    'radius_km',
    'element',
    'weather_from_jst',
    'weather_to_jst',
    'limit',
    'lang',
  ],
  get_nearby_snow: ['query', 'place_id', 'point', 'period_hours', 'radius_km', 'limit', 'offset', 'lang'],
  get_live_cameras: ['query', 'place_id', 'offset', 'lang'],
  show_snow_cover: ['latitude', 'longitude', 'date', 'lang'],
  show_weather_map: ['model', 'layer', 'wind', 'temperature', 'latitude', 'longitude', 'time', 'lang'],
  get_statistics: ['station_id', 'hours', 'lang'],
  get_rankings: Object.keys(rankArgs),
  compare_stations: ['station_ids', 'period_hours', 'lang'],
  get_snowfall_totals: ['from_jst', 'to_jst', 'station_ids', ...Object.keys(totalsArgs)],
  search_observations: Object.keys(filterArgs),
  get_upper_air_observations: ['lang', 'reference_at', 'pressure_hpa'],
  get_upper_air_history: ['lang', 'wmo_station_id', 'days', 'pressure_hpa'],
  compare_places: [
    'places',
    'period_hours',
    'radius_km',
    'from_jst',
    'to_jst',
    'include_forecast',
    'forecast_days',
    'models',
    'hourly',
    'lang',
  ],
  get_weather_forecast: [
    'place_id',
    'point',
    'latitude',
    'longitude',
    'elevation',
    'forecast_days',
    'models',
    'hourly',
    'lang',
  ],
};

// The deployment sets the avalanche switches from GitHub variables. A missing tool must still fail the release check.
export function releaseToolInputs(vars = {}) {
  if (!appEnabled(vars)) return baseInputs;
  const selection = ['region', 'query', 'place_id', 'point', 'offset', 'latitude', 'longitude', 'lang'];
  return {
    ...baseInputs,
    show_avalanche_danger: selection,
    refresh_avalanche_danger: [...selection, 'view_request_id'],
  };
}

function englishUrl(ctx, path, query = {}) {
  const url = new URL('/en' + path, ctx.origin);
  url.search = new URLSearchParams(query).toString();
  return url.href;
}

function stamp(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

// Pass the actual definition to the SDK so its output validator is mandatory, independent of the client's cache.
async function callTool(ctx, name, args, attempt = 1) {
  const { mcpClient, toolDefinitions } = ctx.shared;
  ctx.evidence('MCP call', { name, args, attempt });
  const result = await requestAttempt.run(attempt, () =>
    mcpClient.callTool(
      { name, arguments: args },
      {
        signal: ctx.signal,
        timeout: 15_000,
        toolDefinition: toolDefinitions.get(name),
      },
    ),
  );
  ctx.check(name + ' succeeded', false, result.isError ?? false);
  ctx.check(
    name + ' returned a structured object',
    true,
    !!result.structuredContent && typeof result.structuredContent === 'object',
  );
  return result.structuredContent;
}

async function citation(ctx, result, path, query, expected) {
  const url = englishUrl(ctx, path, query);
  ctx.check('MCP citation path, origin, language and filters', url, result.url);
  const response = await ctx.request(result.url, { headers: { accept: 'text/markdown' } });
  ctx.check('Citation HTTP status', 200, response.status);
  ctx.check('Citation language', lang, response.headers.get('content-language'));
  ctx.check('Citation media type', 'text/markdown', response.headers.get('content-type')?.split(';')[0]);
  const body = await response.text();
  ctx.check(
    'Citation identifies the same HTML view and requested conditions',
    [],
    ['](' + url + ')', ...expected].filter((value) => !body.includes(value)),
  );
}

export async function verifyMcp(ctx) {
  const client = new Client(
    { name: 'powdercrawl-release-verification', version: '1.0' },
    { versionNegotiation: { mode: 'legacy' } },
  );
  const streams = [];
  const sdkErrors = new Set();
  client.onerror = (error) => sdkErrors.add(error.name);
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', ctx.origin), {
    fetch(url, init) {
      const exchange = ctx.request(url, init, requestAttempt.getStore() ?? 1);
      if (init.method === 'GET') {
        // The SDK opens its optional event stream in the background after initialization.
        streams.push(
          exchange.then(
            (response) => ({ response }),
            (error) => ({ error }),
          ),
        );
      } else {
        const method = init.body && JSON.parse(init.body).method;
        return exchange.then(async (response) => {
          // The SDK embeds failed POST bodies in errors. Report the HTTP exchange without echoing a proxy error page.
          if (!response.ok) {
            await response.body?.cancel();
            throw new Error('MCP ' + method + ' returned HTTP ' + response.status);
          }
          if (method === 'notifications/initialized')
            ctx.check('Server accepted the initialized notification', 202, response.status);
          return response;
        });
      }
      return exchange;
    },
  });
  ctx.onClose(() => client.close());
  await client.connect(transport, {
    signal: ctx.signal,
    timeout: 15_000,
  });
  ctx.check('Initialized server', 'Powdercrawl', client.getServerVersion()?.name);
  const { tools } = await client.listTools(undefined, { signal: ctx.signal, timeout: 15_000 });
  for (const stream of streams) {
    const { response, error } = await stream;
    if (error) throw error;
    ctx.check('Optional MCP stream status', true, response.status === 405 || response.status === 200);
    if (response.status === 200)
      ctx.check(
        'Optional MCP stream media type',
        'text/event-stream',
        response.headers.get('content-type')?.split(';')[0],
      );
  }
  const inputs = releaseToolInputs(ctx.env);
  ctx.check(
    'Every advertised tool has a release case',
    Object.keys(inputs).sort(),
    tools.map((tool) => tool.name).sort(),
  );
  for (const tool of tools) {
    if (['show_avalanche_danger', 'show_snow_cover', 'show_weather_map'].includes(tool.name)) {
      ctx.check(tool.name + ' advertises resources', true, !!client.getServerCapabilities()?.resources);
      ctx.check(tool.name + ' has a UI resource', true, tool._meta?.ui?.resourceUri?.startsWith('ui://'));
    }
    if (tool.name === 'refresh_avalanche_danger')
      ctx.check('The JAN refresh tool is app-only', ['app'], tool._meta?.ui?.visibility);
    if (tool.name === 'show_avalanche_danger' || tool.name === 'refresh_avalanche_danger') {
      // Inspect the public contract without requesting any live avalanche data.
      const fields = ['candidates', 'guidance', 'nextUrl', 'region', 'regions', 'status', 'url'];
      if (tool.name === 'show_avalanche_danger') fields.push('announcedAt', 'expiresAt');
      ctx.check(
        tool.name + ' exposes only the expected public fields',
        fields.sort(),
        Object.keys(tool.outputSchema?.properties ?? {}).sort(),
      );
    }
    ctx.check(
      tool.name + ' input and output schema types',
      ['object', 'object'],
      [tool.inputSchema.type, tool.outputSchema?.type],
    );
    ctx.check(
      tool.name + ' missing public input properties',
      [],
      inputs[tool.name].filter((key) => !Object.hasOwn(tool.inputSchema.properties ?? {}, key)),
    );
    let citationFields = tool.outputSchema.properties;
    if (tool.name === 'compare_places') citationFields = citationFields?.places?.items?.properties;
    if (tool.name === 'get_live_cameras')
      citationFields = citationFields?.cameras?.items?.properties?.pages?.items?.properties;
    ctx.check(tool.name + ' output schema describes a citation URL', true, Object.hasOwn(citationFields ?? {}, 'url'));
  }
  Object.assign(ctx.shared, {
    mcpClient: client,
    toolDefinitions: new Map(tools.map((tool) => [tool.name, tool])),
    callTool,
  });

  const upper = await callTool(ctx, 'get_upper_air_observations', { lang });
  ctx.check(
    'Soundings use a common reference time',
    true,
    stamp(upper.referenceAt) &&
      upper.stations.length === 16 &&
      upper.stations.every((s) => s.referenceAt === upper.referenceAt),
  );
  ctx.check('Upper-air coverage', upper.stations.filter((s) => s.status === 'received').length, upper.receivedStations);
  await citation(ctx, upper, '/upper-air', {}, ['47412', '850 hPa', 'WIS 2.0']);
  const soundings = await callTool(ctx, 'get_upper_air_history', { wmo_station_id: '47412', lang });
  ctx.check(
    'Sapporo upper-air history',
    ['47412', 14],
    [soundings.station.wmoStationId, soundings.observations.length],
  );
  await citation(ctx, soundings, '/upper-air/47412', {}, ['Sapporo', 'WIS 2.0']);
  const search = await callTool(ctx, 'search_stations', searchArgs);
  const station = search.stations.find(({ id }) => id === '48141');
  ctx.check(
    'Hakuba in Nagano, equipped for snow depth',
    ['白馬', 'Hakuba', 'nagano', true],
    [station?.name, station?.nameEn, station?.prefectureId, station?.elements.includes('snow_depth')],
  );
  const stationPath = '/stations/' + station.id;
  ctx.check('Station URL from search', englishUrl(ctx, stationPath), station.url);
  ctx.shared.station = station;
  ctx.shared.onboardingSearch = { args: searchArgs, result: search };

  const snow = await callTool(ctx, 'get_nearby_snow', { query: '白馬岳', lang });
  ctx.check(
    'Mount Shirouma resolves to snow readings around the summit, nearest station first',
    ['observations', 'mountain-000465', 'summit', 24, 50, 5, station.id],
    [
      snow.status,
      snow.place?.id,
      snow.place?.point,
      snow.hours,
      snow.radiusKm,
      snow.rows.length,
      snow.rows[0]?.station.id,
    ],
  );
  const places = await callTool(ctx, 'compare_places', {
    places: [{ place_id: snow.place.id }, { place_id: 'ski-000360', point: 'base' }],
    include_forecast: false,
    lang,
  });
  ctx.check(
    'Mountain and resort base share the Hakuba station without requesting forecasts',
    [['summit', 'base'], [station.id, station.id], [station.id], true],
    [
      places.places.map((place) => place.point),
      places.places.map((place) => place.stationId),
      places.rows.map((row) => row.station.id),
      places.places.every((place) => place.url && !place.forecast),
    ],
  );
  ctx.check(
    'Nearby snow readings share one observation hour and stay in distance order',
    true,
    stamp(snow.observedAt) &&
      snow.rows.every(
        ({ station, distanceKm, observation }, i) =>
          station.elements.includes('snow_depth') &&
          distanceKm <= snow.radiusKm &&
          (i === 0 || distanceKm >= snow.rows[i - 1].distanceKm) &&
          observation.observedAt === snow.observedAt,
      ),
  );
  await citation(ctx, snow, '/observations/nearby-snow', { place_id: snow.place.id }, [snow.place.name, station.url]);

  const { areas, url: areasUrl } = await callTool(ctx, 'list_regions', { lang });
  ctx.check(
    'Regions, prefectures and multi-prefecture areas listed for the region argument',
    [8, 47, 7, 'chubu'],
    [
      areas.filter(({ type }) => type === 'region').length,
      areas.filter(({ type }) => type === 'prefecture').length,
      areas.filter(({ type }) => type === 'multi_prefecture').length,
      areas.find(({ id, type }) => id === station.prefectureId && type === 'prefecture')?.regionId,
    ],
  );
  ctx.check(
    'Hokuriku member prefectures',
    hokurikuPrefectures,
    areas.find(({ id, type }) => id === 'hokuriku' && type === 'multi_prefecture')?.prefectureIds,
  );
  ctx.check('Area directory URL', englishUrl(ctx, '/regions'), areasUrl);
  const hokuriku = await callTool(ctx, 'get_rankings', { ...rankArgs, region: '北陸' });
  ctx.check(
    'Hokuriku ranking covers active snow stations in its member prefectures',
    true,
    hokuriku.total > 0 && hokuriku.rows.every(({ station }) => hokurikuPrefectures.includes(station.prefectureId)),
  );
  await citation(ctx, hokuriku, '/regions/hokuriku/rankings/snowfall/24h', { limit: 3 }, [
    'Hokuriku 24-hour snowfall ranking',
  ]);

  const stationArgs = { station_id: station.id, lang };
  const nearbyArgs = {
    latitude: station.latitude,
    longitude: station.longitude,
    element: 'snow_depth',
    radius_km: 1,
    limit: 1,
    lang,
  };
  const sampledAt = (ctx.shared.sampledAt = {});
  async function sample(key, name, args) {
    const start = Date.now();
    const result = await callTool(ctx, name, args);
    sampledAt[key] = { start, end: Date.now() };
    ctx.shared[key] = result;
    return result;
  }
  const latest = await sample('latest', 'get_latest_observations', stationArgs);
  const hourly = (ctx.shared.hourly = await callTool(ctx, 'get_observation_history', { ...stationArgs, hours: 24 }));
  const daily = await sample('daily', 'get_observation_history', {
    ...stationArgs,
    interval: 'daily',
    days: 2,
  });
  const nearby = await callTool(ctx, 'find_nearby_stations', nearbyArgs);
  const stats = await sample('statistics', 'get_statistics', { ...stationArgs, hours: 3 });
  const ranking = (ctx.shared.ranking = await callTool(ctx, 'get_rankings', rankArgs));
  const comparison = (ctx.shared.comparison = await callTool(ctx, 'compare_stations', {
    station_ids: comparisonIds,
    period_hours: 3,
    lang,
  }));
  const filtered = (ctx.shared.filtered = await callTool(ctx, 'search_observations', filterArgs));
  const totals = (ctx.shared.totals = await callTool(ctx, 'get_snowfall_totals', totalsArgs));
  const totalled = totals.rows.find((row) => row.snowfall.value !== null);
  const period = { from_jst: totals.start, to_jst: totals.end };
  const behindTotal =
    totalled && (await callTool(ctx, 'get_observation_history', { station_id: totalled.station.id, ...period, lang }));
  const snowfallOnly =
    totalled &&
    (await callTool(ctx, 'get_observation_history', {
      station_id: totalled.station.id,
      ...period,
      elements: ['snowfall1h'],
      lang,
    }));
  const measures = (name) => totalled?.station.elements.includes(name);
  const readingsOnly =
    measures('temperature') &&
    measures('precipitation') &&
    (await callTool(ctx, 'get_observation_history', {
      station_id: totalled.station.id,
      ...period,
      elements: ['temperature', 'precipitation1h'],
      lang,
    }));

  ctx.check(
    'Station identity of latest, hourly, daily and statistics',
    Array(4).fill([station.id, station.url]),
    [latest, hourly, daily, stats].map(({ station: s }) => [s.id, s.url]),
  );
  ctx.check(
    'Station at the searched coordinates',
    [[station.id, station.url, 0]],
    nearby.stations.map(({ station: s, distanceKm }) => [s.id, s.url, distanceKm]),
  );
  ctx.check(
    'JMA catalog and observation source URLs',
    [masterSource, ...Array(8).fill(jma)],
    [nearby, search, latest, hourly, daily, stats, ranking, comparison, filtered].map((r) => r.source),
  );
  const obs = latest.observation;
  for (const [key, observedAt, source] of [
    ['snowDepth', obs.observedAt, (at) => sourceUrl('snc', at)],
    ['snowfall24h', obs.observedAt, (at) => sourceUrl('sndall', at)],
    ['snowfall1h', obs.snowfall1h?.observedAt, hourlySnowfallSourceUrl],
  ]) {
    const metric = obs[key];
    if (metric?.state === 'observed' || metric?.state === 'no_phenomenon' || metric?.sourceUrl) {
      ctx.check(
        key + ' citation has a valid reporting hour',
        true,
        stamp(observedAt) && Date.parse(observedAt) % HOUR === 0,
      );
      ctx.check(
        key + ' JMA source identifies its own observation hour',
        source(Date.parse(observedAt)),
        metric.sourceUrl,
      );
    }
  }
  ctx.check(
    'Latest snow units and rolling periods',
    ['cm', 'cm', 'cm', [3, 6, 12, 24, 48, 72]],
    [obs.snowDepth?.unit, obs.snowfall24h?.unit, obs.snowfall1h?.unit, obs.snowfallPeriods?.map((r) => r.hours)],
  );
  const { hours: _hours, ...rolling24h } = obs.snowfallPeriods.find((r) => r.hours === 24);
  ctx.check('24-hour snowfall in latest matches the 24-hour period', obs.snowfall24h, rolling24h);
  ctx.check(
    'Hourly samples and daily reporting windows',
    [24, 24, 'daily', 2, 2],
    [hourly.hours, hourly.observations.length, daily.interval, daily.days, daily.observations.length],
  );
  ctx.check(
    'Consecutive hourly history with snow-depth units',
    true,
    hourly.observations.every(
      (row, i, rows) =>
        stamp(row.observedAt) &&
        row.snowDepth?.unit === 'cm' &&
        (i === 0 || Date.parse(row.observedAt) - Date.parse(rows[i - 1].observedAt) === HOUR),
    ),
  );
  if (behindTotal) {
    ctx.check(
      'Hourly history between the same JST hours adds up to the time-window total',
      [totals.start, totals.end, totals.hours, totalled.snowfall.value],
      [
        behindTotal.start,
        behindTotal.end,
        behindTotal.observations.length,
        behindTotal.observations.reduce((sum, row) => sum + row.snowfall1h.value, 0),
      ],
    );
    const { observations: rows, ...context } = behindTotal;
    const { observations: snowfallRows, ...snowfallContext } = snowfallOnly;
    ctx.check(
      'Hourly history with elements ["snowfall1h"] keeps the period and each 1-hour snowfall, cited to AMeDAS',
      [
        { ...context, source: totals.source, elements: ['snowfall1h'], unpublishedHours: totals.unpublishedHours },
        rows.map(({ observedAt, snowfall1h }) => ({ observedAt, snowfall1h })),
      ],
      [snowfallContext, snowfallRows],
    );
    if (readingsOnly) {
      ctx.check(
        'Hourly history with elements ["temperature","precipitation1h"] keeps those readings of each row',
        rows.map(({ observedAt, precipitationPeriods, weather }) => ({
          observedAt,
          precipitation1h: precipitationPeriods.find(({ hours }) => hours === 1),
          ...(weather && {
            weather: {
              observedAt: weather.observedAt,
              fetchedAt: weather.fetchedAt,
              publishedAt: weather.publishedAt,
              sourceUrl: weather.sourceUrl,
              qualitySystem: weather.qualitySystem,
              temperature: weather.temperature,
            },
          }),
        })),
        readingsOnly.observations,
      );
    }
  }
  ctx.check(
    'Each daily sample ends at the close of its JST reporting date',
    true,
    daily.observations.every(
      (row) =>
        row.snowDepthMax?.unit === 'cm' &&
        Date.parse(row.observedAt) === Date.parse(row.date + 'T00:00:00+09:00') + 24 * HOUR,
    ),
  );
  const depth = stats.snowDepth;
  ctx.check(
    'Snow depth statistics period, units and coverage',
    [3, 'cm', 3, 2 * HOUR, depth.validCount / 3],
    [stats.hours, stats.unit, depth.expectedCount, Date.parse(stats.end) - Date.parse(stats.start), depth.coverage],
  );
  if (depth.validCount) {
    ctx.check(
      'Valid depth statistics have ordered numbers and a last observation in the window',
      true,
      [depth.min, depth.mean, depth.max].every(Number.isFinite) &&
        depth.min <= depth.mean &&
        depth.mean <= depth.max &&
        stamp(stats.lastValidObservedAt) &&
        Date.parse(stats.start) <= Date.parse(stats.lastValidObservedAt) &&
        Date.parse(stats.lastValidObservedAt) <= Date.parse(stats.end),
    );
  } else {
    ctx.check(
      'No valid samples produce null statistics',
      [null, null, null, null],
      [depth.min, depth.mean, depth.max, stats.lastValidObservedAt],
    );
  }
  ctx.check(
    'Statistics refers to the same station and history window',
    englishUrl(ctx, stationPath + '/hourly', { hours: 3 }),
    stats.historyUrl,
  );
  ctx.evidence('Statistics', {
    station: station.id,
    hours: stats.hours,
    start: stats.start,
    end: stats.end,
    unit: stats.unit,
    ...depth,
  });
  ctx.check(
    'Hourly history citation used for cross-format verification',
    englishUrl(ctx, stationPath + '/hourly', { hours: 24 }),
    hourly.url,
  );
  await citation(ctx, search, '/stations', { q: 'Hakuba', region: 'nagano' }, [
    '| ' + station.nameEn + ' | ' + station.id + ' |',
    'Search term: Hakuba',
  ]);
  await citation(ctx, latest, stationPath, {}, [station.nameEn, station.id, '24-hour snowfall']);
  await citation(ctx, daily, stationPath + '/daily', { days: 2 }, [station.nameEn, 'Requested window: 2 days']);
  const { lang: _language, ...nearbyQuery } = nearbyArgs;
  await citation(ctx, nearby, '/stations/nearby', nearbyQuery, [station.url, station.nameEn, 'Radius: 1 km']);
  await citation(ctx, stats, stationPath + '/statistics', { hours: 3 }, [station.nameEn, 'Period: 3 hours']);
  await citation(ctx, ranking, '/regions/nagano/rankings/snowfall/24h', { limit: 3 }, [
    'Nagano 24-hour snowfall ranking',
  ]);
  await citation(ctx, comparison, '/stations/compare', { station_ids: comparisonIds.join(','), period_hours: 3 }, [
    ...comparisonIds,
    'Snowfall period: 3 hours',
  ]);
  await citation(
    ctx,
    filtered,
    '/observations/search',
    { region: 'nagano', period_hours: 3, min_elevation: 500, min_snow_depth: 0, sort: 'snow_depth', limit: 3 },
    ['Nagano', 'Elevation at least: 500 m', 'Snow depth at least: 0 cm', 'Snowfall period: 3 hours'],
  );
  await citation(
    ctx,
    totals,
    '/observations/snowfall-totals',
    { from_jst: totals.start.slice(0, 16), to_jst: totals.end.slice(0, 16), region: 'nagano', limit: 3 },
    ['Nagano time-window snowfall ranking', '(' + totals.hours + (totals.hours === 1 ? ' reading)' : ' readings)')],
  );
  ctx.check('SDK background protocol errors', [], [...sdkErrors]);
}

function eligible(reading) {
  return (
    reading?.unit === 'cm' &&
    reading.state === 'observed' &&
    Number.isFinite(reading.value) &&
    [5, 8].includes(reading.quality)
  );
}

function tiesPastLimit(result, limit) {
  const omitted = result.omittedTiedStations;
  return (
    Number.isInteger(omitted) &&
    result.rows.length + omitted <= result.eligible &&
    (result.rows.length === limit || omitted === 0)
  );
}

export function verifyQueries(ctx) {
  const { ranking, comparison, filtered, totals } = ctx.shared;
  if (!ranking || !comparison || !filtered || !totals)
    ctx.blocked('MCP ranking, comparison, filtered search or snowfall totals result unavailable');
  for (const [label, result, hours] of [
    ['ranking', ranking, 24],
    ['comparison', comparison, 3],
    ['search', filtered, 3],
  ]) {
    ctx.evidence(label, {
      hours: result.hours,
      observedAt: result.observedAt,
      rows: result.rows.map(({ station, observation, reading, snowfall, rank }) => ({
        station: station.id,
        elevation: station.elevation,
        area: station.prefectureId,
        observedAt: observation.observedAt,
        depth: observation.snowDepth,
        snowfall: reading ?? snowfall,
        rank,
      })),
    });
    ctx.check(label + ' period', hours, result.hours);
    ctx.check(
      label + ' distinct stations',
      result.rows.length,
      new Set(result.rows.map(({ station }) => station.id)).size,
    );
    for (const { station, observation, reading, snowfall } of result.rows) {
      ctx.check(label + ' localized station citation', englishUrl(ctx, '/stations/' + station.id), station.url);
      ctx.check(
        label + ' common observation time and units',
        [result.observedAt, 'cm', 'cm'],
        [observation.observedAt, observation.snowDepth.unit, (reading ?? snowfall).unit],
      );
    }
  }
  ctx.evidence('ranking counts', {
    counts: [ranking.total, ranking.eligible, ranking.excluded],
    omittedTiedStations: ranking.omittedTiedStations,
  });
  ctx.check(
    'Ranking eligibility and truncation',
    [ranking.total, Math.min(rankArgs.limit, ranking.eligible), true],
    [ranking.eligible + ranking.excluded, ranking.rows.length, tiesPastLimit(ranking, rankArgs.limit)],
  );
  let expectedRank = 0;
  for (const [i, { rank, reading, observation, station }] of ranking.rows.entries()) {
    const previous = ranking.rows[i - 1]?.reading.value ?? Infinity;
    if (previous !== reading.value) expectedRank = i + 1;
    ctx.check(
      'Eligible Nagano snowfall, descending, competition rank',
      ['nagano', true, true, expectedRank],
      [station.prefectureId, eligible(reading), reading.value <= previous, rank],
    );
    ctx.check('Ranked 24-hour total is the station reading', observation.snowfall24h, reading);
  }
  ctx.check(
    'Comparison includes both requested stations',
    comparisonIds,
    comparison.rows.map(({ station }) => station.id),
  );
  ctx.check('Missing comparison IDs', [], comparison.missingStationIds);
  ctx.evidence('snowfall totals', {
    start: totals.start,
    end: totals.end,
    latestPublishedAt: totals.latestPublishedAt,
    unpublishedHours: totals.unpublishedHours,
    counts: [totals.total, totals.eligible, totals.excluded],
    omittedTiedStations: totals.omittedTiedStations,
    rows: totals.rows.map(({ rank, station, snowfall }) => ({ rank, station: station.id, ...snowfall })),
  });
  const start = Date.parse(totals.start);
  const end = Date.parse(totals.end);
  ctx.check(
    'Snowfall totals run from the latest 21:00 JST to the latest published hour',
    [end, 21, totals.hours, 'cm', amedas],
    [
      Date.parse(totals.latestPublishedAt),
      new Date(start + 9 * HOUR).getUTCHours(),
      (end - start) / HOUR,
      totals.unit,
      totals.source,
    ],
  );
  ctx.check(
    'An unpublished hour inside the period leaves no station with a total',
    [true, 0],
    [
      totals.unpublishedHours.every((hour) => stamp(hour) && start < Date.parse(hour) && Date.parse(hour) <= end),
      totals.unpublishedHours.length && totals.eligible,
    ],
  );
  ctx.check(
    'Snowfall total eligibility and truncation',
    [totals.total, Math.min(totalsArgs.limit, totals.eligible), true],
    [totals.eligible + totals.excluded, totals.rows.length, tiesPastLimit(totals, totalsArgs.limit)],
  );
  let totalRank = 0;
  for (const [i, { rank, station, snowfall }] of totals.rows.entries()) {
    const previous = totals.rows[i - 1]?.snowfall.value ?? Infinity;
    if (previous !== snowfall.value) totalRank = i + 1;
    ctx.check(
      'Complete Nagano snowfall totals, descending, competition rank',
      ['nagano', totals.hours, totals.hours, true, totalRank],
      [
        station.prefectureId,
        snowfall.validCount,
        snowfall.expectedCount,
        Number.isInteger(snowfall.value) && snowfall.value >= 0 && snowfall.value <= previous,
        rank,
      ],
    );
  }
  ctx.check('Filtered result count', Math.min(filterArgs.limit, filtered.total), filtered.rows.length);
  for (const [i, { station, observation }] of filtered.rows.entries()) {
    const depth = observation.snowDepth;
    ctx.check(
      'Nagano elevation, depth bounds and descending valid snow depth',
      ['nagano', true, true, true, true],
      [
        station.prefectureId,
        station.elevation >= filterArgs.min_elevation,
        eligible(depth),
        depth.value >= filterArgs.min_snow_depth,
        depth.value <= (filtered.rows[i - 1]?.observation.snowDepth.value ?? Infinity),
      ],
    );
  }
  for (const [label, result] of [
    ['ranking', ranking],
    ['comparison', comparison],
    ['search', filtered],
  ]) {
    if (result.observedAt === null || !result.rows.length)
      ctx.blocked(label + ' has no comparable readings at its current reference hour');
    ctx.check(label + ' timestamp is JST with its offset', true, stamp(result.observedAt));
  }
}

async function expectToolError(ctx, name, args, reason) {
  ctx.evidence('MCP call expecting a tool error', { name, args });
  const response = await ctx.shared.mcpClient.callTool(
    { name, arguments: args },
    { timeout: 15_000, signal: ctx.signal },
  );
  ctx.check(name + ' reports the expected tool error', true, response.isError);
  ctx.check(name + ' error has no successful result', true, response.structuredContent === undefined);
  ctx.check(
    name + ' error explains ' + reason,
    true,
    response.content.some((item) => item.type === 'text' && reason.test(item.text)),
  );
}

export async function verifyInvalid(ctx) {
  const missingId = '00000';
  for (const [path, status, heading] of [
    ['/stations/' + missingId, 404, 'Page not found'],
    ['/stations/nearby?latitude=91&longitude=138', 400, 'Invalid query'],
    ['/forecast?latitude=91&longitude=138', 400, 'Invalid forecast query'],
  ]) {
    const response = await ctx.request(new URL('/en' + path, ctx.origin), { headers: { accept: 'text/markdown' } });
    ctx.check(path + ' status', status, response.status);
    ctx.check(path + ' error document', '# ' + heading, (await response.text()).split('\n')[0]);
  }
  if (!ctx.shared.toolDefinitions) ctx.blocked('The MCP client could not initialize and list the public tools');
  await expectToolError(ctx, 'get_latest_observations', { station_id: missingId }, /Station not found/);
  // Check availability and validation without submitting a location to the provider on every probe.
  await expectToolError(ctx, 'get_weather_forecast', { latitude: 91, longitude: 138 }, /latitude/i);
  await expectToolError(ctx, 'show_weather_map', { temperature: 500 }, /temperature/i);
  await expectToolError(
    ctx,
    'find_nearby_stations',
    { latitude: 91, longitude: 138 },
    /Invalid arguments for tool find_nearby_stations[\s\S]*latitude/i,
  );
  await expectToolError(
    ctx,
    'get_rankings',
    { region: 'unknown', lang },
    /Unknown region "unknown"[\s\S]*list_regions/,
  );
  await expectToolError(
    ctx,
    'get_observation_history',
    { station_id: '48141', to_jst: '2099-01-01T00:00', lang },
    /Hourly history runs through \d{4}-\d{2}-\d{2}T\d{2}:00 JST/,
  );
  await expectToolError(
    ctx,
    'get_snowfall_totals',
    { to_jst: '2099-01-01T00:00', lang },
    /Hourly snowfall is published through \d{4}-\d{2}-\d{2}T\d{2}:00 JST/,
  );
  const query = 'powdercrawl-no-such-station-00000';
  const empty = await callTool(ctx, 'search_stations', { query, lang });
  ctx.check('Valid search has zero matches', [0, []], [empty.total, empty.stations]);
  await citation(ctx, empty, '/stations', { q: query }, ['No stations match this query.']);

  const { hourly } = ctx.shared;
  if (!hourly?.observations.length) ctx.blocked('Hourly result unavailable for checking quality states');
  const counts = {};
  const invalid = [];
  for (const row of hourly.observations) {
    for (const key of ['snowDepth', 'snowfall1h', 'snowfall24h']) {
      const metric = row[key];
      const state = metric?.state;
      counts[state] = (counts[state] ?? 0) + 1;
      const valid =
        state === 'observed'
          ? Number.isFinite(metric.value)
          : ['missing', 'no_phenomenon', 'not_observed', 'out_of_season'].includes(state) && metric.value === null;
      if (!valid) invalid.push({ metric: key, observedAt: row.observedAt, reading: metric });
    }
  }
  ctx.evidence('Hourly snow reading states encountered', counts);
  ctx.check('Numeric observations and null quality states remain distinct', [], invalid);
}
