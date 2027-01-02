import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { runReleaseProbe } from '../../scripts/release/probe.mjs';
import { runVerification } from '../../scripts/release/verification.mjs';
import { releaseToolInputs } from '../../scripts/release/verify-mcp.mjs';
import { releaseChecks } from '../../scripts/release/verify-release.mjs';
import { localWorker } from '../support/local-worker.mjs';
import { verifyAvalanche } from './avalanche.mjs';
import { verifyPlaceComparison } from './compare-places.mjs';
import { verifyForecast } from './forecast.mjs';
import { verifyOpenAIAppsChallenge } from './openai-apps-challenge.mjs';
import { verifyReadTools } from './read-tools.mjs';
import { verifyUpperAir } from './upper-air.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.now();
const recent = Math.floor(now / HOUR) * HOUR;
const jstDate = (time) => new Date(time + 9 * HOUR).toISOString().slice(0, 10);
const displayDate = (date, lang) =>
  new Intl.DateTimeFormat(lang === 'ja' ? 'ja-JP' : 'en-US', {
    year: 'numeric',
    month: lang === 'ja' ? 'long' : 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(date));
const today = Date.parse(jstDate(now) + 'T00:00:00+09:00');
const seasonCheck = today + 5 * HOUR + 15 * 60_000 - (now < today + 5 * HOUR + 15 * 60_000 ? DAY : 0);
const seasonalDate = jstDate(seasonCheck - DAY);
const dailyDates = [seasonalDate, jstDate(seasonCheck - 2 * DAY)];
const hourlyCron = '0,5,10,53,55 * * * *';
const dailyCron = '15,25,35,45 0-4,10,16,20,22-23 * * *';
const snowfallCron = '7,20,27,30,40,47,50,54 * * * *';
const threeDaysAgo = recent - 72 * HOUR;
const sevenDaysAgo = recent - 168 * HOUR;
const snowDepths = new Map([
  [sevenDaysAgo, 65],
  [threeDaysAgo, 19],
  [recent - 2 * HOUR, 31],
  [recent, 47],
]);
const host = 'powdercrawl-staging.test-account.workers.dev';
const origin = 'https://' + host;
const observed = new Map();
let correct = false;
let correctDaily = false;
let correctHourlySnow = false;
let dailySnowUnavailable = false;
const dailyRequests = [];

// Shift the fixture's ASCII timestamps without re-encoding the original Shift_JIS fields.
async function jma(request) {
  const path = new URL(request.url).pathname;
  const map = path.match(/^\/bosai\/amedas\/data\/map\/(\d{4})(\d\d)(\d\d)(\d\d)0000\.json$/);
  if (map) {
    const [, year, month, day, hour] = map;
    const time = Date.UTC(+year, +month - 1, +day, +hour - 9);
    const data = JSON.parse(
      await readFile(new URL('../fixtures/jma/202611300000-amedas.json', import.meta.url), 'utf8'),
    );
    const snowfall = new Map([
      [recent - 2 * HOUR, 0],
      [recent - HOUR, 1],
      [recent, correctHourlySnow ? 5 : 6],
    ]);
    data['48141'].snow1h = [snowfall.get(time), time === recent - HOUR ? 1 : 0];
    data['48141'].temp = [-1.2, 0];
    data['48141'].wind = [2.8, 1];
    data['48141'].windDirection = [16, 0];
    data['48141'].humidity = [93, 0];
    data['48141'].sun1h = [0.1, 0];
    data['50066'] = { temp: [-7.4, 0] };
    const code = new Map([
      [recent - 2 * HOUR, [30, 0]],
      [recent, [10, 1]],
    ]);
    Object.assign(data['14163'], {
      temp: [-3.1, 0],
      humidity: [87, 0],
      sun1h: [0, 0],
      weather: code.get(time) ?? [null, 6],
      visibility: [6250, 0],
    });
    return Response.json(data);
  }
  const daily = path.match(/\/(mxsnc|sndall|smsnd_sm|predaily)(\d{4})\.csv$/);
  if (daily) {
    const kind = daily[1] === 'smsnd_sm' ? 'smsnd' : daily[1];
    const date = (kind === 'smsnd' ? [seasonalDate] : dailyDates).find((d) => d.slice(5).replace('-', '') === daily[2]);
    assert.ok(date, 'Unexpected JMA day ' + path);
    dailyRequests.push(kind);
    if (dailySnowUnavailable && kind === 'sndall') return new Response(null, { status: 503 });
    const file = await readFile(
      new URL(`../fixtures/jma/${kind === 'predaily' ? '20261205' : '20261129'}-${kind}.csv`, import.meta.url),
      'latin1',
    );
    const [header, ...rows] = file.trimEnd().split(/\r?\n/);
    const shifted = rows.map((line) => {
      const cells = line.split(',');
      cells.splice(4, 3, ...date.split('-'));
      if (kind === 'smsnd') cells.splice(11, 3, ...date.split('-').slice(0, 2), '1');
      else if (kind !== 'predaily' && cells[0] === '48141')
        cells[kind === 'mxsnc' ? 9 : 35] = kind === 'mxsnc' ? '41' : correctDaily ? '36' : '32';
      return cells.join(',');
    });
    return new Response(Buffer.from([header, ...shifted].join('\r\n'), 'latin1'));
  }
  const match = path.match(/\/(\w+)00_(\d{4})(\d\d)(\d\d)(\d\d)00\.csv$/);
  assert.ok(match, request.url);
  const [, kind, year, month, day, hour] = match;
  const fixture = new URL(`../fixtures/jma/202611300000-${kind}.csv`, import.meta.url);
  const file = await readFile(fixture, 'latin1');
  const stamp = Date.UTC(+year, +month - 1, +day, +hour - 9);
  const value = kind === 'snc' ? snowDepths.get(stamp) : correct ? 29 : 23;
  const rows = file.trimEnd().split(/\r?\n/);
  for (let index = 1; index < rows.length; index++) {
    const cells = rows[index].split(',');
    cells.splice(4, 5, year, month, day, hour, '00');
    if (cells[0] === '48141' && (kind === 'snc' || kind === 'sndall')) {
      cells[kind === 'snc' ? 9 : 33] = String(value);
      if (kind === 'sndall') {
        for (const [index, amount] of [11, 13, 18, value, 31, 41].entries()) {
          cells.splice(21 + 4 * index, 4, String(amount), '8', String(amount + 50), '8');
        }
      }
      observed.set(kind + stamp, value);
      if (kind === 'snc' && stamp === threeDaysAgo) {
        cells[10] = correct ? '1' : '5';
        if (correct) cells[9] = '';
      }
    }
    if (cells[0] === '11016' && kind === 'snc' && stamp === recent) {
      cells[9] = '';
      cells[10] = '1';
    }
    rows[index] = cells.join(',');
  }
  if (kind === 'sndall' && stamp === recent) {
    for (const [id, amount] of [
      ['48031', 17],
      ['48061', 17],
      ['48066', 8],
    ]) {
      const cells = Array(rows[0].split(',').length).fill('');
      cells[0] = id;
      cells.splice(4, 5, year, month, day, hour, '00');
      cells.splice(33, 2, String(amount), '8');
      rows.push(cells.join(','));
    }
  }
  if (kind === 'preall') {
    const rainOnly = rows[1].split(',');
    rainOnly[0] = '11001';
    rainOnly.splice(25, 2, '0.5', '8');
    rows.push(rainOnly.join(','));
  }
  return new Response(Buffer.from(rows.join('\r\n'), 'latin1'));
}

const expectedTools = releaseToolInputs();
await verifyOpenAIAppsChallenge();
await verifyAvalanche(origin);
await verifyForecast(origin);
await verifyPlaceComparison(origin);
await verifyUpperAir(origin);
const assetsDirectory = fileURLToPath(new URL('../../apps/worker/public/', import.meta.url));
// Have Miniflare use the staging URL for both request.url and the Host header checked by MCP.
const { runtime, db, scheduled } = await localWorker(jma, assetsDirectory, { upstream: origin });
const client = new Client({ name: 'powdercrawl-acceptance', version: '1.0' });
try {
  const skill = await readFile(new URL('../../plugins/chatgpt/skills/powdercrawl/SKILL.md', import.meta.url));
  const webSkill = await readFile(new URL('../../apps/worker/public/agent-onboarding/SKILL.md', import.meta.url));
  assert.deepEqual(webSkill, skill, 'The built Web asset contains the bundled plugin skill');
  const skillsIndex = await runtime.dispatchFetch(origin + '/.well-known/agent-skills/index.json', {
    redirect: 'manual',
  });
  assert.equal(skillsIndex.status, 200);
  assert.match(skillsIndex.headers.get('content-type'), /^application\/json/);
  assert.equal(skillsIndex.headers.get('access-control-allow-origin'), '*');
  const [listedSkill] = (await skillsIndex.json()).skills;
  const servedSkill = await runtime.dispatchFetch(new URL(listedSkill.url, origin).toString(), { redirect: 'manual' });
  assert.equal(servedSkill.status, 200);
  assert.match(servedSkill.headers.get('content-type'), /^text\/markdown/);
  assert.equal(
    listedSkill.digest,
    'sha256:' +
      createHash('sha256')
        .update(Buffer.from(await servedSkill.arrayBuffer()))
        .digest('hex'),
    'The Agent Skills index digest matches the served SKILL.md',
  );
  const logo = await readFile(new URL('../../plugins/chatgpt/assets/powdercrawl-logo.png', import.meta.url));
  const webLogo = await runtime.dispatchFetch(origin + '/brand/powdercrawl-logo.png', { redirect: 'manual' });
  assert.equal(webLogo.status, 200);
  assert.equal(webLogo.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await webLogo.arrayBuffer()), logo);
  const mapModule = await runtime.dispatchFetch(origin + '/weather-map/map.js');
  assert.equal(mapModule.status, 200);
  assert.equal(mapModule.headers.get('access-control-allow-origin'), '*');
  await mapModule.body?.cancel();
  // A cached gzip file must decode exactly once, just like the original R2 response.
  const grid = Buffer.from(new Float32Array([1.2, -3, 5.6, NaN]).buffer);
  const file = 'icon/2027010100/2027010101-surface.bin';
  const bucket = await runtime.getR2Bucket('RAW');
  await bucket.put('weather-map/v1/' + file, gzipSync(grid));
  for (let i = 0; ; i++) {
    const response = await runtime.dispatchFetch(origin + '/api/weather-map/' + file, {
      headers: { 'Accept-Encoding': 'gzip' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), grid);
    if (response.headers.get('cf-cache-status') === 'HIT') break;
    assert.ok(i < 10, 'Weather grid reached the edge cache');
    await delay(50);
  }
  const { results: activeStations } = await db
    .prepare('SELECT id, region_id,snow_id FROM stations WHERE is_active=1 ORDER BY id')
    .all();
  const count = activeStations.filter((station) => station.snow_id !== null).length;
  await db
    .prepare('UPDATE precipitation_start SET day=?,first_hour=?')
    .bind(today - 3 * DAY, sevenDaysAgo)
    .run();
  await db.prepare('UPDATE weather_start SET first_hour=?').bind(sevenDaysAgo).run();
  assert.ok(count > 300);
  for (const hour of snowDepths.keys()) {
    await scheduled(hourlyCron, hour + 53 * 60_000);
  }
  assert.equal(await db.prepare('SELECT count(*) AS n FROM observations').first('n'), snowDepths.size * count);
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', origin), {
    fetch(url, init) {
      const headers = new Headers(init.headers);
      headers.set('cf-connecting-ip', '192.0.2.1');
      return runtime.dispatchFetch(url.toString(), { ...init, headers });
    },
  });
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), Object.keys(expectedTools).sort());
  assert.ok(tools.every((tool) => tool.annotations.readOnlyHint && tool.outputSchema));
  for (const tool of tools) {
    assert.ok(tool.title?.trim(), `Missing display title for ${tool.name}`);
    assert.doesNotMatch(JSON.stringify(tool.outputSchema), /"freshness":/, tool.name);
  }
  const inputs = new Map(tools.map((tool) => [tool.name, tool.inputSchema.properties]));
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    assert.doesNotMatch(JSON.stringify(result.structuredContent), /"freshness":/, name);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent, name);
    const update = JSON.parse(result.content[1].text);
    for (const tool of update.addedTools) assert.ok(inputs.has(tool), tool);
    for (const [tool, fields] of Object.entries(update.addedInputs)) {
      for (const field of fields) assert.ok(Object.hasOwn(inputs.get(tool), field), tool + '.' + field);
    }
    assert.deepEqual(update.historyElements, inputs.get('get_observation_history').elements.items.enum);
    return result.structuredContent;
  }
  const cameras = await call('get_live_cameras', { query: 'ルスツリゾート' });
  assert.equal(cameras.place.id, 'ski-000006');
  const board = cameras.cameras.find((c) => c.gauges.some((g) => g.kind === 'new_snow'));
  assert.ok(board.pages[0].url && board.feeds[0].url && board.gauges[0].instructions);
  const hakubaResorts = await call('get_live_cameras', { query: '白馬' });
  const goryu = hakubaResorts.candidates.find((c) => c.id === 'ski-000359');
  assert.ok(goryu);
  const views = await call('get_live_cameras', { place_id: goryu.id });
  assert.deepEqual(views.place, goryu);
  assert.ok(views.cameras.some((c) => c.location === 'ALPS360テラス' && c.feeds.length));
  assert.ok(!views.cameras.some((c) => c.id === 'cam-000292'));
  assert.match(views.guidance, /Last-Modified/);

  async function formats(url, expected, absent = [], client = undefined) {
    const headers = (accept) => (client ? { accept, 'cf-connecting-ip': client } : { accept });
    for (const accept of ['text/html', 'text/markdown']) {
      const response = await runtime.dispatchFetch(url, { headers: headers(accept) });
      assert.equal(response.status, 200, url);
      assert.ok(response.headers.get('content-type').startsWith(accept));
      assert.equal(response.headers.get('x-powdercrawl-cache'), 'miss');
      let body = await response.text();
      let hit = false;
      for (let attempt = 0; attempt < 10 && !hit; attempt++) {
        await delay(20);
        const cached = await runtime.dispatchFetch(url, { headers: headers(accept) });
        const cache = cached.headers.get('x-powdercrawl-cache');
        const nextBody = await cached.text();
        hit = cache === 'hit';
        if (hit) {
          assert.equal(nextBody, body);
        } else {
          assert.equal(cache, 'miss');
          assert.equal(cached.status, 200, url);
          body = nextBody;
        }
      }
      assert.ok(hit, 'No cache hit for ' + url + ' ' + accept);
      const content =
        accept === 'text/html'
          ? body.replace(/<a\b[^>]*\bhref="([^"]+)"[^>]*>/g, ' $1 ').replace(/<[^>]+>/g, '')
          : body;
      for (const needle of expected) assert.ok(content.includes(String(needle)), url + ' expected ' + needle);
      for (const needle of absent) assert.ok(!content.includes(needle), url + ' unexpectedly contains ' + needle);
    }
  }
  const hakuba = await call('search_stations', { query: '白馬' });
  const { stations } = hakuba;
  assert.equal(stations[0].id, '48141');
  assert.ok(!('hint' in hakuba));
  for (const query of ['宗谷岬', '苗場スキー場']) {
    const { hint } = await call('search_stations', { query });
    assert.match(hint, /get_nearby_snow/, query);
    assert.match(hint, /find_nearby_stations/, query);
  }
  for (const invalid of [
    {},
    { query: '　' },
    { query: '白馬岳', place_id: 'mountain-000465' },
    { place_id: 'mountain-000000' },
    { query: '白馬岳', point: 'base' },
    { query: '白馬岳', radius_km: 0 },
    { query: '白馬岳', period_hours: 2 },
  ]) {
    assert.equal(
      (await client.callTool({ name: 'get_nearby_snow', arguments: invalid })).isError,
      true,
      JSON.stringify(invalid),
    );
  }
  assert.ok(!('hint' in (await call('search_stations', { query: '宗谷岬', element: 'precipitation' }))));
  const allIds = activeStations.map((station) => station.id);
  const hokkaidoIds = activeStations.filter((station) => station.region_id === 'hokkaido').map((station) => station.id);
  assert.ok(hokkaidoIds.length > 20);
  for (const [path, expected] of [
    ['/stations', allIds],
    ['/en/stations', allIds],
    ['/en/stations?region=hokkaido&page=2&limit=5&offset=7', hokkaidoIds],
  ]) {
    for (const accept of ['text/html', 'text/markdown']) {
      const response = await runtime.dispatchFetch(origin + path, { headers: { accept } });
      assert.equal(response.status, 200, path);
      const body = await response.text();
      const markdown = accept === 'text/markdown';
      const entry = markdown ? /^\| .+? \| (\d{5}) \|/gm : /\/stations\/(\d{5})"/g;
      const ids = Array.from(body.matchAll(entry), (match) => match[1]);
      assert.deepEqual(ids, expected, path + ' ' + accept);
      // Claude Code reads the first 100,000 characters of a page.
      if (markdown) assert.ok(body.length < 100_000, path + ' ' + body.length);
      assert.doesNotMatch(body, /次のページ|前のページ|Next page|Previous page/);
    }
  }
  const slice = await call('search_stations', { offset: 51, limit: 2, lang: 'en' });
  assert.deepEqual(
    slice.stations.map((station) => station.id),
    allIds.slice(51, 53),
  );
  const sliceMd = await (await runtime.dispatchFetch(slice.url, { headers: { accept: 'text/markdown' } })).text();
  for (const { nameEn, id } of slice.stations) assert.ok(sliceMd.includes(`| ${nameEn} | ${id} |`));
  for (const [query, canonicalText, expected] of [
    ['　'.repeat(100) + 'Ｈａｋｕｂａ ', 'Hakuba', '48141'],
    ['妙高', '妙高', '54816'],
    ['㍿'.repeat(25), '株式会社'.repeat(25), 'この条件に該当する観測所はありません。'],
  ]) {
    const search = await call('search_stations', { query });
    assert.equal(new URL(search.url).searchParams.get('q'), canonicalText);
    for (const url of [search.url, origin + '/stations?' + new URLSearchParams({ q: query })]) {
      const page = await runtime.dispatchFetch(url);
      assert.equal(page.status, 200);
      assert.ok((await page.text()).includes(expected));
    }
  }
  const tooLong = '㍿'.repeat(26);
  assert.equal((await client.callTool({ name: 'search_stations', arguments: { query: tooLong } })).isError, true);
  assert.equal((await runtime.dispatchFetch(origin + '/stations?' + new URLSearchParams({ q: tooLong }))).status, 400);
  const args = { station_id: stations[0].id };
  const rainArgs = { station_id: '11001' };
  const rainLatest = await call('get_latest_observations', rainArgs);
  assert.deepEqual(
    rainLatest.observation.precipitationPeriods.map((p) => p.hours),
    [1, 3, 6, 12, 24, 48, 72],
  );
  assert.equal(rainLatest.observation.precipitationPeriods[0].value, 0.5);
  assert.equal(rainLatest.observation.precipitationPeriods[0].unit, 'mm');
  assert.ok(!('snowDepth' in rainLatest.observation));
  const rainHistory = await call('get_observation_history', { ...rainArgs, hours: 1 });
  assert.equal(rainHistory.observations[0].precipitationPeriods[0].value, 0.5);
  const beforeSnow = await call('get_latest_observations', args);
  assert.equal(beforeSnow.seasonSnowfall, null);
  assert.equal(beforeSnow.observation.snowfall1h.value, null);
  for (const time of [recent - 2 * HOUR, recent - HOUR, recent]) {
    await scheduled(snowfallCron, time + 54 * 60_000);
  }
  dailySnowUnavailable = true;
  await assert.rejects(scheduled(dailyCron, seasonCheck));
  assert.equal(await db.prepare('SELECT end_date FROM season_publication').first('end_date'), seasonalDate);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM daily_ingests').first('n'), 0);
  assert.deepEqual(dailyRequests.sort(), ['mxsnc', 'predaily', 'smsnd', 'sndall']);
  dailyRequests.length = 0;
  dailySnowUnavailable = false;
  await scheduled(dailyCron, seasonCheck + 10 * 60_000);
  assert.deepEqual(dailyRequests, ['sndall'], 'Resume only the unfinished daily file after season success');
  await scheduled(dailyCron, seasonCheck + 2 * HOUR);
  const latest = await call('get_latest_observations', args);
  const rainDaily = await call('get_observation_history', { ...rainArgs, interval: 'daily', days: 3 });
  const dailyRain = rainDaily.observations.find((row) => row.date === seasonalDate);
  assert.equal(dailyRain.precipitationTotal.unit, 'mm');
  assert.ok(dailyRain.precipitationTotal.sourceUrl.includes('predaily'));
  assert.ok(!('snowDepthMax' in dailyRain));
  assert.equal(latest.seasonSnowfall.value, 68);
  assert.equal(latest.seasonSnowfall.endDate, seasonalDate);
  assert.equal(latest.seasonSnowfall.quality, 8);
  assert.equal(latest.observation.snowDepth.value, observed.get('snc' + recent));
  assert.equal(latest.observation.snowDepth.quality, 8);
  assert.equal(latest.observation.snowfall24h.value, 23);
  const { weather, dayExtremes } = latest.observation;
  assert.equal(weather.temperature.value, -1.2);
  assert.equal(weather.windSpeed.value, 2.8);
  assert.equal(weather.windDirection.value, 'N');
  assert.deepEqual([weather.relativeHumidity.value, weather.sunshineDuration.value], [93, 0.1]);
  assert.equal(weather.presentWeather, undefined, 'Regional stations report no weather code');
  assert.equal(dayExtremes.temperatureMax.value, 2.4);
  assert.equal(dayExtremes.temperatureMin.value, -5.5);
  assert.equal(dayExtremes.windMax.value, 4.7);
  assert.equal(dayExtremes.gustMax.value, 12.4);
  const historyWithWeather = await call('get_observation_history', { ...args, hours: 3 });
  assert.deepEqual(historyWithWeather.observations.at(-1).weather, weather);
  assert.deepEqual(historyWithWeather.observations.at(-1).dayExtremes, dayExtremes);
  const fuji = await call('get_latest_observations', { station_id: '50066' });
  assert.equal(fuji.observation.weather.temperature.value, -7.4);
  assert.equal(fuji.observation.weather.windSpeed, undefined);
  assert.equal(fuji.observation.precipitationPeriods, undefined);
  const fujiHistory = await call('get_observation_history', { station_id: '50066', hours: 1 });
  assert.deepEqual(fujiHistory.observations[0].weather, fuji.observation.weather);
  const snowfall = latest.observation.snowfall1h;
  assert.equal(snowfall.value, 6);
  assert.equal(snowfall.qualitySystem, 'amedas_aqc');
  assert.equal(snowfall.quality, 0);
  assert.equal(Date.parse(snowfall.observedAt), recent);
  assert.ok(snowfall.fetchedAt && snowfall.publishedAt);
  assert.equal(Date.parse(latest.observation.observedAt), recent);
  assert.deepEqual(
    latest.snowDepthChanges.map(({ hours, value, unit }) => [hours, value, unit]),
    [
      [72, 28, 'cm'],
      [168, -18, 'cm'],
    ],
  );
  for (const change of latest.snowDepthChanges) {
    const start = recent - change.hours * HOUR;
    assert.equal(change.zeroAssumedAt, null);
    assert.equal(change.observedSpan, null);
    assert.equal(Date.parse(change.start.observedAt), start);
    assert.equal(change.start.snowDepth.value, snowDepths.get(start));
    assert.equal(change.start.snowDepth.quality, change.hours === 72 ? 5 : 8);
    assert.equal(change.end.observedAt, latest.observation.observedAt);
    assert.deepEqual(change.end.snowDepth, latest.observation.snowDepth);
  }
  const enLatest = await call('get_latest_observations', { ...args, lang: 'en' });
  assert.deepEqual(enLatest.snowDepthChanges, latest.snowDepthChanges);
  const changeValues = ['+28 cm', '-18 cm', ...latest.snowDepthChanges.map((c) => c.start.snowDepth.sourceUrl)];
  const seasonValues = ['68 cm', latest.seasonSnowfall.sourceUrl, '/48141/daily'];
  await formats(
    latest.url,
    [
      '白馬',
      '47 cm',
      '6 cm',
      snowfall.sourceUrl,
      '23 cm',
      '3日前比',
      '7日前比',
      '準正常値・注意',
      displayDate(seasonalDate, 'ja') + 'まで',
      ...changeValues,
      ...seasonValues,
    ],
    ['5 (準正常値・注意)'],
  );
  await formats(
    enLatest.url,
    [
      'Hakuba',
      '3-day change',
      '7-day change',
      'quasi-normal, caution',
      displayDate(seasonalDate, 'en'),
      ...changeValues,
      ...seasonValues,
    ],
    ['5 (quasi-normal, caution)'],
  );

  const sapporo = await call('get_latest_observations', { station_id: '14163' });
  assert.equal(sapporo.observation.snowDepth.state, 'no_phenomenon');
  assert.equal(sapporo.observation.snowDepth.value, null);
  assert.equal(sapporo.observation.snowDepth.quality, 8);
  assert.deepEqual(
    sapporo.snowDepthChanges.map((c) => c.value),
    [null, null],
  );
  await formats(sapporo.url, ['札幌', '積雪なし', '算出不可'], ['現象なし']);

  const wakkanai = await call('get_latest_observations', { station_id: '11016' });
  const endMissing = wakkanai.snowDepthChanges[0];
  assert.equal(endMissing.end.snowDepth.state, 'missing');
  assert.equal(endMissing.end.snowDepth.value, null);
  assert.equal(endMissing.zeroAssumedAt, 'end');
  assert.equal(endMissing.value, -2);
  assert.equal(endMissing.observedSpan.value, 0);
  assert.equal(Date.parse(endMissing.observedSpan.start.observedAt), threeDaysAgo);
  assert.equal(Date.parse(endMissing.observedSpan.end.observedAt), recent - 2 * HOUR);
  await formats(wakkanai.url, ['稚内', '-2 cm（参考値）', '欠測', '観測で確認できた変化'], ['欠測（0 cmと仮定）']);

  const history = await call('get_observation_history', args);
  assert.equal(history.hours, 72);
  assert.equal(history.observations.length, 72);
  assert.deepEqual(
    history.observations.slice(-3).map((o) => o.snowDepth.value),
    [31, null, 47],
  );
  assert.deepEqual(
    history.observations.slice(-4).map((o) => o.snowfall1h.value),
    [null, 0, 1, 6],
  );
  const threeHours = await call('get_observation_history', { ...args, hours: 3 });
  assert.deepEqual(
    threeHours.observations.map((o) => o.snowfall1h.quality),
    [0, 1, 0],
  );
  assert.equal(
    threeHours.observations.reduce((total, o) => total + o.snowfall1h.value, 0),
    7,
  );
  const citedHistory = await runtime.dispatchFetch(threeHours.url, { headers: { accept: 'text/markdown' } });
  assert.equal(citedHistory.status, 200);
  const historyMarkdown = await citedHistory.text();
  assert.ok(historyMarkdown.split('\n|')[0].includes('](' + threeHours.url + ')'));
  for (const { snowfall1h } of threeHours.observations) {
    const row = historyMarkdown.split('\n').find((line) => line.startsWith('|') && line.includes(snowfall1h.sourceUrl));
    assert.ok(row?.includes(snowfall1h.value + ' cm') && row.includes('AQC ' + snowfall1h.quality));
  }
  await formats(history.url, ['白馬', '31 cm', '47 cm', '6 cm', snowfall.sourceUrl]);
  const jstHour = (time) => new Date(time + 9 * HOUR).toISOString().slice(0, 16);
  const totalArgs = { station_ids: ['48141'], from_jst: jstHour(recent - 3 * HOUR), to_jst: jstHour(recent) };
  const hakubaTotal = ({ rows }) =>
    rows.map(({ rank, station, snowfall: s }) => [rank, station.id, s.value, s.validCount, s.quasiNormalCount]);
  const totals = await call('get_snowfall_totals', totalArgs);
  assert.deepEqual(hakubaTotal(totals), [[1, '48141', 7, 3, 1]]);
  const totalsClient = '192.0.2.5';
  await formats(totals.url, ['白馬', '7 cm'], [], totalsClient);
  correctHourlySnow = true;
  await scheduled(snowfallCron, recent + HOUR + 7 * 60_000);
  assert.equal((await call('get_latest_observations', args)).observation.snowfall1h.value, 5);
  await formats(history.url, ['5 cm', snowfall.sourceUrl], ['6 cm']);
  assert.deepEqual(hakubaTotal(await call('get_snowfall_totals', totalArgs)), [[1, '48141', 6, 3, 1]]);
  await formats(totals.url, ['6 cm'], ['7 cm'], totalsClient);

  for (const lang of ['ja', 'en']) {
    const daily = await call('get_observation_history', { ...args, interval: 'daily', lang });
    assert.equal(daily.days, 7);
    assert.equal(daily.observations.length, 7);
    const last = daily.observations.find((day) => day.date === dailyDates[0]);
    assert.equal(last.snowDepthMax.value, 41);
    assert.equal(last.snowfall24hMax.value, 32);
    assert.equal(daily.observations[0].snowDepthMax.value, null);
    await formats(daily.url, [
      lang === 'ja' ? '日最深積雪' : 'Daily maximum snow depth',
      displayDate(last.date, lang) + (lang === 'ja' ? '分' : ''),
      '41 cm',
      '32 cm',
      last.snowfall24hMax.sourceUrl,
    ]);
  }
  for (const invalid of [{ interval: 'daily', hours: 24 }, { days: 7 }, { interval: 'daily', days: 31 }]) {
    assert.equal(
      (await client.callTool({ name: 'get_observation_history', arguments: { ...args, ...invalid } })).isError,
      true,
    );
  }
  correctDaily = true;
  await scheduled(dailyCron, seasonCheck + 8 * HOUR);
  const correctedDaily = await call('get_observation_history', { ...args, interval: 'daily' });
  assert.equal(correctedDaily.observations.find((day) => day.date === dailyDates[0]).snowfall24hMax.value, 36);
  await formats(correctedDaily.url, ['36 cm', '32 cm']);

  const ranking = await call('get_rankings', { region: 'nagano' });
  assert.equal(ranking.eligible, 4);
  assert.equal(ranking.excluded, ranking.total - 4);
  assert.equal(ranking.rows[0].rank, 1);
  assert.equal(ranking.rows[0].station.id, '48141');
  assert.equal(ranking.rows[0].observation.snowfall24h.value, 23);
  assert.equal(ranking.observedAt, latest.observation.observedAt);
  await formats(ranking.url, ['長野', '白馬', '23 cm']);
  for (const region of ['長野県', '長野', 'ながの', 'Nagano Prefecture']) {
    assert.deepEqual(await call('get_rankings', { region }), ranking, region);
  }
  const { areas } = await call('list_regions', {});
  assert.equal(areas.find(({ id, type }) => id === 'nagano' && type === 'prefecture').regionId, 'chubu');
  assert.equal(areas.filter(({ type }) => type === 'multi_prefecture').length, 7);
  const hokuriku = await call('get_rankings', { region: '北陸' });
  const three = await call('get_rankings', { region: '北陸三県' });
  assert.ok(hokuriku.total > three.total && three.total > 0);
  const koshinStations = await call('search_stations', { query: 'Hakuba', region: '甲信', lang: 'en' });
  const koshinSnow = await call('search_observations', { region: '甲信', lang: 'en' });
  for (const [result, path, label] of [
    [three, '/regions/hokuriku-3/rankings/snowfall/24h', '北陸3県'],
    [koshinStations, '/en/stations?q=Hakuba&region=koshin', 'Hakuba'],
    [koshinSnow, '/en/observations/search?region=koshin', 'Hakuba'],
  ]) {
    assert.equal(result.url, origin + path);
    for (const accept of ['text/html', 'text/markdown']) {
      const response = await runtime.dispatchFetch(result.url, {
        headers: { accept, 'cf-connecting-ip': '192.0.2.4' },
      });
      assert.equal(response.status, 200);
      assert.ok((await response.text()).includes(label));
    }
  }
  for (const region of ['全国', '日本', 'Japan', 'ALL']) {
    const national = await call('get_rankings', { region, limit: 5, lang: 'en' });
    const alias = new URL('/en/rankings/snowfall/24h', origin);
    alias.search = new URLSearchParams({ region, limit: '5' }).toString();
    const redirect = await runtime.dispatchFetch(alias.href, { redirect: 'manual' });
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.get('location'), national.url);
    const page = await runtime.dispatchFetch(national.url);
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes('Japan 24-hour snowfall ranking'));
  }
  assert.equal((await runtime.dispatchFetch(origin + '/rankings/snowfall/24h?region=unknown')).status, 404);
  assert.equal((await client.callTool({ name: 'get_rankings', arguments: { region: 'unknown' } })).isError, true);
  const en = await call('get_rankings', { region: 'nagano', lang: 'en' });
  await formats(en.url, ['Nagano', 'Hakuba', '23 cm']);

  await verifyReadTools(call, runtime, latest);

  const sapporoArgs = { station_id: '14163', lang: 'en' };
  const sapporoLatest = await call('get_latest_observations', sapporoArgs);
  const sapporoWeather = sapporoLatest.observation.weather;
  assert.equal(Date.parse(sapporoWeather.observedAt), recent);
  assert.deepEqual(
    ['relativeHumidity', 'sunshineDuration', 'presentWeather', 'visibility'].map((key) => [
      sapporoWeather[key].value,
      sapporoWeather[key].unit,
      sapporoWeather[key].quality,
    ]),
    [
      [87, '%', 0],
      [0, 'h', 0],
      [10, 'code', 1],
      [6250, 'm', 0],
    ],
  );
  assert.equal(sapporoWeather.presentWeather.label, 'Snow');
  await formats(sapporoLatest.url, ['Sapporo', 'Snow (10)', '87 %', '6250 m', sapporoWeather.sourceUrl]);
  const sapporoHistory = await call('get_observation_history', { ...sapporoArgs, hours: 3 });
  assert.deepEqual(
    sapporoHistory.observations.map((row) => [
      row.weather.presentWeather.value,
      row.weather.presentWeather.quality,
      row.weather.presentWeather.state,
    ]),
    [
      [null, 0, 'missing'],
      [null, 6, 'missing'],
      [10, 1, 'observed'],
    ],
  );

  const nearbyWeather = await call('find_nearby_stations', {
    latitude: 43.06,
    longitude: 141.33,
    radius_km: 10,
    lang: 'en',
    weather_from_jst: jstHour(recent - 2 * HOUR),
    weather_to_jst: jstHour(recent),
  });
  assert.equal(nearbyWeather.weatherWindow.requestedHours, 3);
  assert.equal(nearbyWeather.total, 1);
  assert.equal(nearbyWeather.stations[0].station.id, sapporoArgs.station_id);
  assert.deepEqual(nearbyWeather.stations[0].weatherMatch, {
    reportedHours: 1,
    latest: {
      value: 10,
      label: 'Snow',
      quality: 1,
      observedAt: sapporoWeather.observedAt,
      sourceUrl: sapporoWeather.sourceUrl,
    },
  });
  for (const accept of ['text/html', 'text/markdown']) {
    const response = await runtime.dispatchFetch(nearbyWeather.url, { headers: { accept } });
    assert.equal(response.status, 200);
    const page = await response.text();
    for (const expected of ['Sapporo', '1 / 3', 'Snow (10)', 'AQC 1', sapporoWeather.sourceUrl]) {
      assert.ok(page.includes(expected), accept + ' ' + expected);
    }
  }

  const { versionId } = await (await runtime.dispatchFetch(origin + '/.well-known/powdercrawl-release')).json();
  const verification = await runVerification({
    checks: releaseChecks,
    outputDir: resolve('.tmp/release-verification-e2e', randomUUID()),
    env: {
      STAGING_HOSTNAME: host,
      POWDERCRAWL_URL: origin,
      EXPECTED_RELEASE_SHA: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      EXPECTED_WORKER_VERSION: versionId,
      CF_ACCESS_CLIENT_ID: 'fixture-id',
      CF_ACCESS_CLIENT_SECRET: 'fixture-secret',
    },
    fetchImpl: async (url, init) => {
      assert.equal(url.hostname, host);
      const headers = new Headers(init.headers);
      if (!headers.has('cf-access-client-id') && !headers.has('cf-access-client-secret')) {
        assert.ok(['/', '/.well-known/powdercrawl-release'].includes(url.pathname));
        return Response.redirect('https://team.cloudflareaccess.com/cdn-cgi/access/login/' + url.hostname, 302);
      }
      assert.equal(headers.get('cf-access-client-id'), 'fixture-id');
      assert.equal(headers.get('cf-access-client-secret'), 'fixture-secret');
      headers.set('cf-connecting-ip', '192.0.2.3');
      const response = await runtime.dispatchFetch(url.href, { ...init, headers });
      // Model the script added at the edge on the Access-protected domain.
      if (
        ['/', '/stations/48141'].includes(url.pathname) &&
        response.headers.get('content-type')?.startsWith('text/html')
      ) {
        const script = '<script defer src="https://static.cloudflareinsights.com/beacon.min.js/v123abc"></script>';
        return new Response((await response.text()).replace('</head>', script + '</head>'), {
          headers: response.headers,
          status: response.status,
        });
      }
      return response;
    },
  });
  console.log(
    'Local release profile:',
    verification.report.elapsedMs,
    'ms,',
    verification.report.requests.length,
    'HTTP requests',
  );
  assert.equal(verification.report.status, 'PASS', 'Inspect ' + verification.outputDir + '/summary.md');
  assert.deepEqual(verification.report.release.access, { '/': 302, '/.well-known/powdercrawl-release': 302 });
  for (const id of ['F1', 'F2']) {
    assert.ok(verification.report.cases[id].evidence.some(({ label }) => label.endsWith(' blocked Cloudflare beacon')));
  }

  const probe = await runReleaseProbe(origin, async (url, init) => {
    const probeHeaders = new Headers(init.headers);
    assert.equal(probeHeaders.get('user-agent'), 'powdercrawl-release-probe/1.0');
    probeHeaders.set('cf-connecting-ip', '192.0.2.2');
    const response = await runtime.dispatchFetch(url.href, { ...init, headers: probeHeaders });
    const headers = new Headers(response.headers);
    headers.set('cf-ray', 'ABCDEF0123456789-NRT');
    return new Response(response.body, { status: response.status, headers });
  });
  const webSamples = probe.filter((row) => row.surface === 'web');
  assert.equal(webSamples.length, 84);
  assert.ok(webSamples.filter((row) => row.cache === 'bypass').every((row) => row.attempt === 1));
  assert.equal(webSamples.filter((row) => row.operation === 'nearbySnow').length, 4);
  assert.ok(webSamples.some((row) => row.cache === 'hit'));
  assert.ok(webSamples.filter((row) => row.operation === 'search').every((row) => row.cache === 'bypass'));
  const mcpOperations = probe
    .filter((row) => row.surface === 'mcp' && row.method === 'POST')
    .map((row) => row.operation);
  assert.deepEqual(mcpOperations, [
    'initialize',
    'notifications/initialized',
    'tools/list',
    'search',
    'latest',
    'history',
    'dailyHistory',
    'rankings',
    'nearby',
    'nearbySnow',
    'compare',
    'statistics',
    'searchObservations',
    'snowfallTotals',
    'upperAirObservations',
    'upperAirHistory',
  ]);
  assert.deepEqual(
    probe.filter((row) => !row.ok),
    [],
  );
  assert.ok(probe.every((row) => row.rayId === 'abcdef0123456789'));
  const unavailable = await runReleaseProbe(origin, async (url, init) => {
    if (url.pathname !== '/mcp') return new Response(null, { status: 429 });
    const { id } = JSON.parse(init.body);
    return Response.json({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Unavailable' } });
  });
  assert.equal(unavailable.length, 105);
  assert.ok(unavailable.every((row) => !row.ok));
  assert.equal(unavailable.at(-1).operation, 'initialize');
  assert.equal(unavailable.at(-1).status, 200);

  correct = true;
  await scheduled(snowfallCron, recent + 23 * HOUR + 50 * 60_000);
  const revised = await call('get_rankings', { region: 'nagano' });
  assert.equal(revised.rows[0].observation.snowfall24h.value, 29);
  await formats(ranking.url, ['白馬', '29 cm']);
  await formats(latest.url, ['29 cm', '+28 cm', '-18 cm']);
  await scheduled(snowfallCron, threeDaysAgo + 23 * HOUR + 50 * 60_000);
  const correctedLatest = await call('get_latest_observations', args);
  const [threeDay, sevenDay] = correctedLatest.snowDepthChanges;
  assert.equal(threeDay.value, 47);
  assert.equal(threeDay.zeroAssumedAt, 'start');
  assert.equal(threeDay.start.snowDepth.state, 'missing');
  assert.equal(threeDay.start.snowDepth.value, null);
  const twoHoursAgo = history.observations.at(-3);
  assert.deepEqual(threeDay.observedSpan, {
    value: 16,
    start: { observedAt: twoHoursAgo.observedAt, snowDepth: twoHoursAgo.snowDepth },
    end: threeDay.end,
  });
  assert.deepEqual(sevenDay, latest.snowDepthChanges[1]);
  const correctedEn = await call('get_latest_observations', { ...args, lang: 'en' });
  assert.deepEqual(correctedEn.snowDepthChanges, correctedLatest.snowDepthChanges);
  const observedChange = ['+16 cm', '-18 cm', twoHoursAgo.snowDepth.sourceUrl];
  await formats(
    latest.url,
    ['+47 cm（参考値）', '欠測', '観測で確認できた変化', ...observedChange],
    ['欠測（0 cmと仮定）', '1 (資料なし)'],
  );
  await formats(
    enLatest.url,
    ['+47 cm (estimate)', 'Missing', 'Change between available observations', ...observedChange],
    ['Missing (assumed 0 cm)', '1 (unreported)'],
  );
  assert.equal(await db.prepare('SELECT count(*) AS n FROM observations').first('n'), snowDepths.size * count);
  console.log(
    `Passed: scheduled hourly, daily and season ingestion, upper-air ingestion, ${tools.length} MCP tools, nearby snow, daily maxima and corrections, season totals, hourly history, snow depth changes, Nagano ranking, JA/EN HTML and Markdown, release probe.`,
  );
} finally {
  await client.close();
  await runtime.dispose();
}
