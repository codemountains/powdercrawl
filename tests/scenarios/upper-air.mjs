import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { localWorker } from '../support/local-worker.mjs';

export async function verifyUpperAir(origin) {
  const interim = await readFile(new URL('../fixtures/jma/upper-air/IUKC61.bufr', import.meta.url));
  const completed = await readFile(new URL('../fixtures/jma/upper-air/IUSC61.bufr', import.meta.url));
  const reference = Date.parse('2026-12-17T00:00:00Z');
  const cron = '1-56/5 * * * *';
  let final = false;
  let downloads = 0;
  const metadata = [];
  async function cache(request) {
    const url = new URL(request.url);
    if (url.hostname === 'api.open-meteo.com') {
      metadata.push(url.pathname + url.search);
      return Response.json({ last_run_availability_time: reference / 1000 });
    }
    assert.equal(url.hostname, 'global-cache-of-japan.s3.ap-northeast-1.amazonaws.com');
    const prefix = url.searchParams.get('prefix');
    if (!prefix) {
      downloads++;
      assert.ok(url.pathname.includes('/61/RJTD/'));
      return new Response(url.pathname.includes('IUKC') ? interim : completed);
    }
    const kind = prefix.endsWith('K/C/6') ? 'K' : final && prefix.endsWith('S/C/6') ? 'S' : null;
    const id = 'IU' + kind + 'C61RJTD170000';
    const key = prefix + '1/RJTD/' + id + '/20261217003127_110/1797467487/A_' + id + '_C_RJTD_20261217003127_110.bufr';
    const file = kind === 'K' ? interim : completed;
    const content = kind
      ? `<Contents><Key>${key}</Key><Size>${file.length}</Size><LastModified>2026-12-17T00:${kind === 'K' ? '31' : '43'}:00Z</LastModified><ETag>&quot;0123456789abcdef0123456789abcdef&quot;</ETag></Contents>`
      : '';
    return new Response(
      `<ListBucketResult><KeyCount>${kind ? 1 : 0}</KeyCount><IsTruncated>false</IsTruncated>${content}</ListBucketResult>`,
    );
  }
  const at = (minute) => reference + minute * 60_000;
  const { runtime, scheduled, db } = await localWorker(cache, undefined, {
    now: at(46),
    upstream: origin,
    forecastEnabled: true,
  });
  const client = new Client({ name: 'powdercrawl-upper-air', version: '1.0' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', origin), {
        fetch: (url, init) => runtime.dispatchFetch(url.toString(), init),
      }),
    );
    const { tools } = await client.listTools();
    const call = async (name, args) => {
      const res = await client.callTool(
        { name, arguments: args },
        { toolDefinition: tools.find((t) => t.name === name) },
      );
      assert.ok(!res.isError, JSON.stringify(res.content));
      return res.structuredContent;
    };
    assert.equal((await call('get_upper_air_observations', { lang: 'ja' })).receivedStations, 0);
    await scheduled(cron, at(36));
    for (const stage of ['IUKC', 'IUSC']) {
      if (stage === 'IUSC') {
        final = true;
        await scheduled(cron, at(46));
      }
      for (const lang of ['ja', 'en']) {
        const all = await call('get_upper_air_observations', { lang });
        assert.equal(all.referenceAt, jstTimestamp(reference));
        assert.equal(all.receivedStations, 1);
        const site = all.stations.find((s) => s.wmoStationId === '47412');
        const history = await call('get_upper_air_history', { lang, wmo_station_id: '47412' });
        assert.equal(history.observations.length, 14);
        assert.deepEqual(history.observations.at(-1).levels, site.levels);
        assert.equal(site.source.bulletin, stage + '61RJTD');
        assert.deepEqual(
          site.levels.map((l) => l.temperatureC),
          [-1.6, -13, -23.5],
        );
        assert.deepEqual(
          site.levels.map((l) => [l.dewPointC, l.relativeHumidityPercent]),
          [
            [-34.24, 6.2],
            [-40.57, 7.9],
            [-24.86, 88.5],
          ],
        );
        const filtered = await call('get_upper_air_observations', { lang, pressure_hpa: 700 });
        assert.deepEqual(filtered.stations.find((s) => s.wmoStationId === '47412').levels, [site.levels[1]]);
        for (const url of [all.url, history.url]) {
          for (const ext of ['', '.md']) {
            const response = await runtime.dispatchFetch(url + ext);
            assert.equal(response.status, 200, url);
            assert.equal(response.headers.get('content-language'), lang);
            const body = await response.text();
            if (!ext) {
              const json = body.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)?.[1];
              assert.ok(json, url);
              const dataset = JSON.parse(json);
              assert.equal(dataset['@type'], 'Dataset');
              assert.match(dataset.description, /(?:気象庁|JMA).*WIS 2\.0 Core.*Powdercrawl/);
            }
            for (const needle of [
              lang === 'ja' ? '札幌' : 'Sapporo',
              '-1.60',
              '-13.00',
              '-23.50',
              '-34.24 °C',
              '-40.57 °C',
              '-24.86 °C',
              '6.2 %',
              '7.9 %',
              '88.5 %',
              '850 hPa',
              'WIS 2.0',
            ]) {
              assert.ok(body.includes(needle), url + ext + ' missing ' + needle);
            }
            if (url === history.url) {
              for (const term of [stage + '61RJTD', '1479 gpm', '178°', '7.6 m/s', '08:34:23'])
                assert.ok(body.includes(term), term);
            }
          }
        }
      }
    }
    await scheduled(cron, at(51));
    // Only the :46 tick polls for new forecast runs. Scheduled requests never include a location.
    assert.equal(metadata.length, 6);
    for (const path of metadata) assert.match(path, /^\/data\/\w+\/static\/meta\.json$/);
    const kv = await runtime.getKVNamespace('FORECAST_CACHE');
    assert.equal((await kv.list()).keys.length, 1);
    assert.equal(downloads, 2);
    assert.equal(await db.prepare('SELECT count(*) n FROM upper_air_current').first('n'), 1);
    const bucket = await runtime.getR2Bucket('RAW');
    assert.equal((await bucket.list({ prefix: 'raw/wis2/' })).objects.length, 2);
  } finally {
    await client.close();
    await runtime.dispose();
  }
}
