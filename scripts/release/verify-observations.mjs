import { isDeepStrictEqual } from 'node:util';
import { morningReleaseHour } from '@powdercrawl/snow-data/jma/release-slots';
import { DAY, HOUR, JST, jstDayStart } from '@powdercrawl/snow-data/jma/source';
import { comparisonCutoff, expectedObservationHour } from '@powdercrawl/snow-data/query/hourly-time';

// The smallest hourly window offered in the UI also exercises the edge cache.
const station = '48141';
const hours = 24;
const path = '/en/stations/' + station + '/hourly';
const metrics = { 'Snow depth': 'snowDepth', '1-hour snowfall': 'snowfall1h', '24-hour snowfall': 'snowfall24h' };
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const states = {
  'No snow on the ground': 'no_phenomenon',
  'No snow phenomenon': 'no_phenomenon',
  'Out of season': 'out_of_season',
  'Not observed': 'not_observed',
  Missing: 'missing',
};

function reading(label, quality) {
  const numeric = /^(\d+(?:\.\d+)?) cm$/.exec(label);
  const state = numeric ? 'observed' : Object.hasOwn(states, label) && states[label];
  if (!state) throw new Error('Unrecognized hourly snow reading: ' + label.slice(0, 80));
  return { value: numeric ? Number(numeric[1]) : null, unit: 'cm', state, quality };
}

function qualityCode(text) {
  const code = /\bQuality (AQC )?(\d+)\b/.exec(text);
  return code ? (code[1] ?? '') + code[2] : null;
}

function observedHour(label) {
  const date = /^(\w{3}) (\d{1,2}), (\d{4}) (\d{2}):00 JST$/.exec(label);
  const month = months.indexOf(date?.[1]);
  if (month === -1) throw new Error('Invalid English observation time: ' + label.slice(0, 80));
  return new Date(Date.UTC(+date[3], month, +date[2], +date[4]) - JST).toISOString();
}

const plain = (cell) => cell.replace(/<[^>]*>/g, '');

function htmlHistory(ctx, body, url) {
  const data = JSON.parse(body.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)?.[1] ?? 'null');
  ctx.check(
    'HTML language, station and view URL',
    ['en', station, url.href],
    [data?.inLanguage, data?.spatialCoverage?.identifier, data?.url],
  );
  ctx.check(
    'HTML snow metrics use centimetres',
    Object.keys(metrics).map((name) => [name, 'cm']),
    data.variableMeasured
      .filter(({ name }) => Object.hasOwn(metrics, name))
      .map(({ name, unitText }) => [name, unitText]),
  );
  ctx.check(
    'HTML requested window',
    true,
    /<dt>Requested window<\/dt><dd><time [^>]+>[^<]+<\/time> – <time [^>]+>[^<]+<\/time> \(24 hours\)<\/dd>/.test(body),
  );
  const table = body.match(/<table class="history-readings">([\s\S]*?)<\/table>/)?.[1] ?? '';
  const headings = Array.from(table.matchAll(/<th scope="col">([^<]+)<\/th>/g), (m) => m[1]);
  const rows = [];
  for (const [, row] of table.matchAll(/<tr><th scope="row">([\s\S]*?)<\/tr>/g)) {
    const time = row.match(/<time class="history-time" datetime="([^"]+)" aria-label="([^"]+)"/);
    if (!time || observedHour(time[2]) !== time[1]) throw new Error('History row has inconsistent observation times');
    const details = new Map(Array.from(row.matchAll(/<dt>([^<]+)<\/dt><dd>([\s\S]*?)<\/dd>/g), (m) => [m[1], m[2]]));
    const visible = Array.from(row.matchAll(/<td>([\s\S]*?)<\/td>/g), (m) => m[1].split('<small')[0]);
    const readings = {};
    for (const [heading, key] of Object.entries(metrics)) {
      const cell = details.get(heading) ?? '';
      const label = plain(cell.match(/<strong class="reading-value">([\s\S]*?)<\/strong>/)?.[1] ?? '');
      const shown = plain(visible[headings.indexOf(heading) - 1] ?? '');
      if (shown !== label)
        throw new Error(heading + ' visible cell "' + shown + '" differs from details "' + label + '"');
      const notes = cell.match(/<small class="reading-notes">([\s\S]*?)<\/small>/)?.[1] ?? '';
      readings[key] = reading(label, qualityCode(plain(notes)));
    }
    rows.push({ observedAt: time[1], readings });
  }
  return rows;
}

function markdownHistory(ctx, body, url) {
  ctx.check(
    'Markdown identifies station, requested window and HTML citation',
    true,
    body.startsWith('# Hakuba, Nagano – hourly observations\n') &&
      body.includes('- Station number: ' + station + '\n') &&
      /\n- Requested window: [^\n]+ – [^\n]+ \(24 hours\)\n/.test(body) &&
      body.includes('Page URL: [Hakuba, Nagano – hourly observations](' + url.href + ')'),
  );
  const table = body.match(/^\| Observed \|[^\n]*\n\| --- \|[^\n]*\n((?:\|[^\n]+\n)+)/m);
  if (!table) throw new Error('Missing Markdown hourly observations table');
  const cells = (line) => line.slice(2, -2).split(' | ');
  const headings = cells(table[0].split('\n')[0]);
  return table[1]
    .trimEnd()
    .split('\n')
    .map((line) => {
      const fields = cells(line);
      const readings = {};
      for (const [heading, key] of Object.entries(metrics)) {
        const text = fields[headings.indexOf(heading)] ?? '';
        readings[key] = reading(text.split(' · ')[0], qualityCode(text));
      }
      return { observedAt: observedHour(fields[0]), readings };
    });
}

function checkWindow(ctx, source, rows) {
  ctx.check(source + ' full consecutive hourly window', hours, rows.length);
  const end = Date.parse(rows[0].observedAt);
  ctx.check(
    source + ' observations on distinct reporting hours',
    true,
    end % HOUR === 0 && rows.every((r, i) => Date.parse(r.observedAt) === end - i * HOUR),
  );
  return { source, rows };
}

async function webSamples(ctx, attempt) {
  const samples = [];
  const url = new URL(path + '?hours=' + hours, ctx.origin);
  // Exercise ordinary HTML on the very same URL before and after content negotiation.
  for (const [source, format, suffix] of [
    ['HTML before', 'html', ''],
    ['Accept Markdown', 'markdown', ''],
    ['HTML after', 'html', ''],
    ['.md', 'markdown', '.md'],
  ]) {
    const target = new URL(url);
    target.pathname += suffix;
    const init = source === 'Accept Markdown' ? { headers: { accept: 'text/markdown' } } : {};
    const response = await ctx.request(target, init, attempt);
    ctx.check(source + ' HTTP status', 200, response.status);
    ctx.check(
      source + ' media type and language',
      ['text/' + format, 'en'],
      [response.headers.get('content-type')?.split(';')[0], response.headers.get('content-language')],
    );
    ctx.check(
      source + ' varies by Accept',
      true,
      /(?:^|,)\s*accept\s*(?:,|$)/i.test(response.headers.get('vary') ?? ''),
    );
    const body = await response.text();
    ctx.check(
      source + ' body format',
      true,
      format === 'html' ? body.startsWith('<!doctype html><html lang="en">') : body.startsWith('# '),
    );
    const rows = format === 'html' ? htmlHistory(ctx, body, url) : markdownHistory(ctx, body, url);
    const sample = checkWindow(ctx, source, rows);
    sample.cache = response.headers.get('x-powdercrawl-cache');
    ctx.check(source + ' eligible for the edge cache', true, ['hit', 'miss'].includes(sample.cache));
    samples.push(sample);
  }
  return samples;
}

function mismatch(samples) {
  const [first, ...rest] = samples;
  // Each individual window is already checked for its length and consecutive hours.
  const shifted = rest.find((other) => first.rows[0].observedAt !== other.rows[0].observedAt);
  if (shifted) {
    return {
      changedWindow: true,
      source: shifted.source,
      expected: first.rows[0].observedAt,
      actual: shifted.rows[0].observedAt,
    };
  }
  for (const other of rest) {
    for (const [index, row] of first.rows.entries()) {
      const actual = other.rows[index];
      for (const metric of Object.values(metrics)) {
        if (!isDeepStrictEqual(row.readings[metric], actual.readings[metric])) {
          return {
            source: other.source,
            observedAt: row.observedAt,
            metric,
            expected: row.readings[metric],
            actual: actual.readings[metric],
          };
        }
      }
    }
  }
}

// A CSV correction or an AMeDAS publication can change a value without moving the window.
// Reacquire the entire comparison once, including MCP, before judging a disagreement.
export async function compareSnapshots(ctx, acquire, requireHit = false) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const samples = await acquire(attempt);
    const difference = mismatch(samples);
    const cacheSeen = !requireHit || samples.some((s) => s.cache === 'hit');
    ctx.evidence('Sampled observation window', {
      attempt,
      station,
      hours,
      sources: samples.map(({ source, rows, cache }) => ({
        source,
        cache,
        first: rows.at(-1).observedAt,
        latest: rows[0],
      })),
      difference,
    });
    if (!difference && cacheSeen) {
      ctx.check(
        'Snow depth, 1h/24h snowfall, units and quality agree at each observation hour',
        null,
        difference ?? null,
      );
      if (requireHit) ctx.check('Observed an edge cache hit in the negotiated sequence', true, cacheSeen);
      return samples;
    }
    if (attempt === 2) {
      if (difference?.changedWindow) ctx.blocked('No common observation window after reacquiring the comparison');
      if (difference)
        ctx.check(
          difference.source + ' ' + difference.metric + ' at ' + difference.observedAt,
          difference.expected,
          difference.actual,
        );
      ctx.blocked('No edge cache hit in either representation sequence');
    }
  }
}

export async function verifyFormats(ctx) {
  ctx.shared.webSamples = await compareSnapshots(ctx, (attempt) => webSamples(ctx, attempt), true);
}

function mcpHistory(ctx, history) {
  ctx.check(
    'MCP history station, window and citation',
    [station, hours, ctx.origin + path + '?hours=' + hours],
    [history.station.id, history.hours, history.url],
  );
  const rows = history.observations.toReversed().map((row) => {
    const readings = {};
    for (const key of Object.values(metrics)) {
      const { state, value, unit, quality, observedAt, qualitySystem } = row[key];
      if (key === 'snowfall1h' && (observedAt !== row.observedAt || qualitySystem !== 'amedas_aqc')) {
        throw new Error('Hourly snowfall has the wrong timestamp or quality system for ' + row.observedAt);
      }
      if ((state === 'observed' && !Number.isFinite(value)) || (state !== 'observed' && value !== null)) {
        throw new Error(key + ' has an invalid value for state ' + state + ' at ' + row.observedAt);
      }
      readings[key] = {
        state,
        value,
        unit,
        quality: quality === null ? null : (key === 'snowfall1h' ? 'AQC ' : '') + quality,
      };
    }
    return { observedAt: row.observedAt, readings };
  });
  return checkWindow(ctx, 'MCP', rows);
}

export async function verifyObservations(ctx) {
  if (!ctx.shared.callTool) ctx.blocked('MCP history client unavailable');
  await compareSnapshots(ctx, async (attempt) => {
    const history =
      (attempt === 1 && ctx.shared.hourly) ||
      (await ctx.shared.callTool(ctx, 'get_observation_history', { station_id: station, lang: 'en', hours }, attempt));
    const web = (attempt === 1 && ctx.shared.webSamples) || (await webSamples(ctx, attempt));
    return [mcpHistory(ctx, history), ...web];
  });
}

// The daily job retries the morning release through :45. Allow that entire release
// hour to finish. An early publication of yesterday's values is valid too.
export function dailyWindow(now) {
  const today = jstDayStart(now);
  const day = (n) => new Date(today - n * DAY + JST).toISOString().slice(0, 10);
  return { earliest: day(now < today + (morningReleaseHour + 1) * HOUR ? 2 : 1), latest: day(1) };
}

const usable = (metric) => metric?.state === 'observed' && Number.isFinite(metric.value);

export async function verifyFreshness(ctx) {
  for (const resource of ['/', '/en/stations/' + station, '/site-header.css']) {
    const response = await ctx.request(new URL(resource, ctx.origin));
    ctx.check(resource + ' HTTP status', 200, response.status);
    ctx.check(
      resource + ' staging robots policy',
      true,
      /(?:^|,)\s*noindex\s*(?:,|$)/i.test(response.headers.get('x-robots-tag') ?? ''),
    );
    await response.body?.cancel();
  }
  const { latest, daily, statistics } = ctx.shared;
  if (!latest || !daily || !statistics) ctx.blocked('Missing latest, daily history or statistics MCP result');
  // Shared results were collected by F3 before other cases ran. The Worker may
  // have read on either side of a publication boundary during that request.
  const { sampledAt } = ctx.shared;
  if (
    !sampledAt ||
    !['latest', 'daily', 'statistics'].every((key) => {
      const time = sampledAt[key];
      return Number.isFinite(time?.start) && Number.isFinite(time.end) && time.start <= time.end;
    })
  )
    ctx.blocked('Missing MCP sampling interval for freshness evaluation');
  ctx.evidence(
    'MCP sampling intervals (UTC)',
    Object.fromEntries(
      Object.entries(sampledAt).map(([key, { start, end }]) => [
        key,
        { start: new Date(start).toISOString(), end: new Date(end).toISOString() },
      ]),
    ),
  );
  ctx.check(
    'Freshness station and citations',
    [
      '/en/stations/' + station,
      '/en/stations/' + station + '/daily?days=2',
      '/en/stations/' + station + '/statistics?hours=3',
    ].map((p) => ctx.origin + p),
    [latest.url, daily.url, statistics.url],
  );
  const o = latest.observation;
  const readings = [
    ['snowDepth', o.snowDepth, o.observedAt],
    ['snowfall1h', o.snowfall1h, o.snowfall1h.observedAt],
    ['precipitation1h', o.precipitationPeriods.find((p) => p.hours === 1), o.observedAt],
  ];
  const numeric = readings.filter(([, metric]) => usable(metric));
  ctx.evidence('Hourly readings with metric-specific observation times', readings);
  if (!numeric.length) ctx.blocked('No numeric hourly snow or precipitation reading at Hakuba');
  for (const [key, , observedAt] of numeric) {
    const at = Date.parse(observedAt);
    ctx.check(
      key + ' observed on the hour within the two-hour comparison window',
      true,
      at % HOUR === 0 && at >= comparisonCutoff(sampledAt.latest.start) && at <= sampledAt.latest.end,
    );
  }

  const { earliest } = dailyWindow(sampledAt.daily.start);
  const { latest: yesterday } = dailyWindow(sampledAt.daily.end);
  const completed = daily.observations.filter(({ date }) => date >= earliest && date <= yesterday);
  const freshDay = completed
    .toReversed()
    .find((r) => [r.snowDepthMax, r.snowfall24hMax, r.precipitationTotal].some(usable));
  ctx.evidence('Completed JST days and numeric readings', {
    earliest,
    yesterday,
    days: daily.observations.map((r) => ({
      date: r.date,
      observedAt: r.observedAt,
      snowDepthMax: r.snowDepthMax,
      precipitationTotal: r.precipitationTotal,
      snowfall24hMax: r.snowfall24hMax,
    })),
  });
  if (!freshDay)
    ctx.blocked('No numeric daily reading in the due JST reporting window ' + earliest + ' to ' + yesterday);
  ctx.check(
    'Daily reporting date ends at the next JST midnight',
    new Date(Date.parse(freshDay.date + 'T00:00:00+09:00') + DAY).toISOString(),
    freshDay.observedAt,
  );

  const { start, end, lastValidObservedAt, snowDepth } = statistics;
  ctx.evidence('Snow depth statistics window and latest contributing reading', {
    start,
    end,
    lastValidObservedAt,
    snowDepth,
  });
  if (!snowDepth.validCount || !Number.isFinite(snowDepth.mean) || !lastValidObservedAt)
    ctx.blocked('No numeric snow depth contributed to the statistics window');
  const endTime = Date.parse(end);
  ctx.check(
    'Three-hour statistics span and expected sample count',
    [2 * HOUR, 3],
    [endTime - Date.parse(start), snowDepth.expectedCount],
  );
  ctx.check(
    'Statistics window ends at the current or published reporting hour',
    true,
    endTime % HOUR === 0 &&
      endTime >= expectedObservationHour(sampledAt.statistics.start) &&
      endTime <= sampledAt.statistics.end,
  );
  ctx.check(
    'Last numeric observation belongs to the statistics window',
    true,
    Date.parse(start) <= Date.parse(lastValidObservedAt) && Date.parse(lastValidObservedAt) <= endTime,
  );
}
