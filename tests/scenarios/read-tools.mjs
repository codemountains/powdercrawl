import assert from 'node:assert/strict';

export async function verifyReadTools(call, runtime, latest) {
  // The bilingual citation checks are a separate browser from the ingestion
  // and correction scenarios. Each has the Worker's usual per-client budget.
  const citationClient = { 'cf-connecting-ip': '192.0.2.6' };
  const periods = [3, 6, 12, 24, 48, 72];
  assert.deepEqual(
    latest.observation.snowfallPeriods.map(({ hours, value }) => [hours, value]),
    periods.map((hours, i) => [hours, [11, 13, 18, 23, 31, 41][i]]),
  );

  async function citation(url, expected, lang, nearbySnow) {
    for (const markdown of [false, true]) {
      const target = new URL(url);
      if (markdown) target.pathname += '.md';
      const response = await runtime.dispatchFetch(target.href, { headers: citationClient });
      assert.equal(response.status, 200, target.href);
      assert.equal(response.headers.get('content-language'), lang);
      if (!target.pathname.includes('/rankings/')) {
        const markdownUrl = new URL(url);
        markdownUrl.pathname += '.md';
        const alternate = markdown
          ? '<' + url + '>; rel="alternate"; type="text/html"'
          : '<' + markdownUrl.href + '>; rel="alternate"; type="text/markdown"';
        assert.equal(response.headers.get('link'), '<' + url + '>; rel="canonical", ' + alternate);
      }
      const raw = await response.text();
      if (markdown) assert.ok(raw.includes('](' + url + ')'), 'Markdown links to the same query: ' + url);
      const body = markdown ? raw : raw.replace(/<[^>]+>/g, '');
      for (const text of expected) assert.ok(body.includes(text), target.href + ' expected ' + text);
      if (!nearbySnow) continue;
      const { place, placeSources, rows, source } = nearbySnow;
      for (const href of [source, placeSources[place.kind], placeSources.license]) assert.ok(raw.includes(href), href);
      let previous = -1;
      for (const { station, distanceKm } of rows) {
        const index = raw.indexOf('/stations/' + station.id);
        assert.ok(index > previous, target.href + ' expected station ' + station.id + ' in distance order');
        assert.ok(body.includes(distanceKm + ' km'));
        assert.ok(body.includes(station.elevation + ' m'));
        previous = index;
      }
    }
  }

  const { id, latitude, longitude } = latest.station;
  for (const lang of ['ja', 'en']) {
    const name = lang === 'ja' ? '白馬' : 'Hakuba';
    const ranking = await call('get_rankings', { region: 'nagano', period_hours: 3, lang });
    const winner = ranking.rows[0];
    assert.equal(winner.station.id, id);
    assert.equal(winner.reading.value, 11);
    assert.equal(winner.observation.snowfall24h.value, 23);
    assert.ok(ranking.url.endsWith('/regions/nagano/rankings/snowfall/3h'));
    await citation(ranking.url, [name, '11 cm'], lang);

    const topThree = await call('get_rankings', { region: 'nagano', period_hours: 24, limit: 3, lang });
    const rankingPath = (lang === 'ja' ? '' : '/en') + '/regions/nagano/rankings/snowfall/24h?limit=3';
    assert.equal(topThree.url, new URL(rankingPath, latest.url).href);
    assert.equal(topThree.hours, 24);
    assert.equal(topThree.observedAt, latest.observation.observedAt);
    assert.equal(topThree.eligible, 4);
    assert.deepEqual(
      topThree.rows.map(({ rank, station, reading }) => [rank, station.id, reading.value, reading.unit]),
      [
        [1, '48141', 23, 'cm'],
        [2, '48031', 17, 'cm'],
        [2, '48061', 17, 'cm'],
      ],
    );
    assert.equal(topThree.omittedTiedStations, 0);
    const topTwo = await call('get_rankings', { region: 'nagano', period_hours: 24, limit: 2, lang });
    assert.deepEqual(
      topTwo.rows.map(({ rank, station }) => [rank, station.id]),
      [
        [1, '48141'],
        [2, '48031'],
      ],
    );
    assert.deepEqual([topTwo.omittedTiedStations, topTwo.eligible], [1, 4]);
    const observed = new Date(topThree.observedAt);
    const date = observed.toLocaleDateString(lang === 'ja' ? 'ja-JP' : 'en-US', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: lang === 'ja' ? 'long' : 'short',
      day: 'numeric',
    });
    const time = observed.toLocaleTimeString('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' });
    for (const format of ['text/html', 'text/markdown']) {
      const page = await runtime.dispatchFetch(topThree.url, { headers: { ...citationClient, accept: format } });
      assert.equal(page.status, 200);
      assert.equal(page.headers.get('content-language'), lang);
      const body = await page.text();
      assert.ok(body.includes(date + ' ' + time + ' JST'), 'Ranking page includes the MCP observation time');
      assert.doesNotMatch(body, /\d+分前|\d+ minutes? ago/);
      const html = format === 'text/html';
      const webRows = html ? body.match(/<tr><td>\d+<\/td>.*?<\/tr>/gs) : body.match(/^\| \d+ \|.*$/gm);
      assert.equal(webRows?.length, topThree.rows.length);
      for (const [index, { rank, station, reading, observation }] of topThree.rows.entries()) {
        assert.equal(observation.observedAt, topThree.observedAt);
        const row = webRows[index];
        assert.ok(row.startsWith(html ? '<tr><td>' + rank + '</td>' : '| ' + rank + ' |'));
        assert.ok(row.includes(station.url) && row.includes(lang === 'ja' ? station.name : station.nameEn));
        assert.ok(row.replace(/<[^>]+>/g, '').includes(reading.value + ' ' + reading.unit));
        assert.ok(row.includes(reading.sourceUrl));
      }
    }

    const nearby = await call('find_nearby_stations', { latitude, longitude, radius_km: 1, limit: 1, lang });
    assert.equal(nearby.stations[0].station.id, id);
    assert.equal(nearby.stations[0].distanceKm, 0);
    await citation(nearby.url, [name, String(latest.station.elevation)], lang);

    const comparison = await call('compare_stations', { station_ids: [id, '11016'], period_hours: 3, lang });
    assert.deepEqual(
      comparison.rows.map((row) => row.station.id),
      [id, '11016'],
    );
    assert.equal(comparison.observedAt, ranking.observedAt);
    assert.deepEqual(comparison.rows[0].snowfall, winner.reading);
    assert.equal(comparison.rows[1].observation.snowDepth.value, null);
    await citation(comparison.url, [name, '11016', '11 cm', lang === 'ja' ? '欠測' : 'Missing'], lang);

    const snow = (args) => call('get_nearby_snow', { ...args, lang });
    const mountain = await snow({ query: '白馬岳' });
    assert.equal(mountain.status, 'observations');
    assert.equal(mountain.place.id, 'mountain-000465');
    assert.equal(mountain.place.point, 'summit');
    assert.deepEqual([mountain.radiusKm, mountain.limit, mountain.hours], [50, 5, 24]);
    assert.equal(mountain.rows.length, 5);
    assert.equal(mountain.rows[0].station.id, id);
    assert.deepEqual(mountain.rows[0].snowfall, latest.observation.snowfall24h);
    assert.deepEqual(mountain.rows[0].observation.snowDepth, latest.observation.snowDepth);
    assert.equal(mountain.observedAt, comparison.observedAt);
    assert.equal(mountain.source, comparison.source);
    assert.match(mountain.placeSources.mountain, /\/mountains\/LICENSE$/);
    assert.equal(new URL(mountain.url).searchParams.get('place_id'), mountain.place.id);
    await citation(
      mountain.url,
      [
        name,
        '23 cm',
        '47 cm',
        date + ' ' + time + ' JST',
        lang === 'ja' ? '山頂' : 'Summit',
        lang === 'ja' ? '8 (正常値)' : '8 (normal)',
        lang === 'ja' ? '気象庁 最新データCSV' : 'JMA latest data CSV',
      ],
      lang,
      mountain,
    );

    const close = await snow({ place_id: mountain.place.id, period_hours: 3, radius_km: 15, limit: 1 });
    assert.equal(close.rows.length, 1);
    assert.deepEqual(close.rows[0].snowfall, winner.reading);
    await citation(close.url, [name, '11 cm', '47 cm'], lang);

    const shared = await snow({ query: '乳頭山' });
    assert.equal(shared.status, 'candidates');
    await citation(shared.url, ['乳頭山', '烏帽子岳', 'mountain-000172', 'mountain-016389'], lang);
    const annupuri = await snow({ query: 'ニセコアンヌプリ', point: 'base' });
    assert.equal(annupuri.status, 'candidates');
    assert.equal(annupuri.candidates[0].point, 'base');
    await citation(annupuri.url, ['ニセコアンヌプリ国際スキー場', 'ski-000004'], lang);

    const choices = await snow({ query: '赤倉温泉スキー場' });
    assert.equal(choices.status, 'candidates');
    assert.equal(choices.candidateTotal, 2);
    assert.equal(choices.rows.length, 0);
    await citation(choices.url, ['赤倉温泉スキー場'], lang);
    const resort = choices.candidates.find((candidate) => candidate.id === 'ski-000269');
    const base = await snow({ place_id: resort.id, point: 'base' });
    assert.equal(base.place.point, 'base');
    assert.match(base.placeSources.ski_resort, /\/ski-resorts\/LICENSE$/);
    assert.equal(new URL(base.url).searchParams.get('point'), 'base');
    await citation(base.url, ['赤倉温泉スキー場', lang === 'ja' ? '山麓' : 'Base'], lang, base);

    const empty = await snow({ query: '礼文岳' });
    assert.equal(empty.status, 'no_stations');
    assert.equal(empty.rows.length, 0);
    assert.ok(empty.suggestedRadiusKm > empty.radiusKm);
    await citation(empty.url, ['礼文岳', String(empty.suggestedRadiusKm)], lang);
    const wider = await snow({ place_id: empty.place.id, radius_km: empty.suggestedRadiusKm });
    assert.equal(wider.rows[0].station.id, '11016');
    assert.equal(wider.rows[0].observation.snowDepth.state, 'missing');
    assert.equal((await snow({ query: 'NoSuchMountainOrResort' })).status, 'not_found');

    const stats = await call('get_statistics', { station_id: id, hours: 3, lang });
    const { min, max, mean, validCount, expectedCount, coverage } = stats.snowDepth;
    assert.deepEqual([min, max, mean, validCount, expectedCount, coverage], [31, 47, 39, 2, 3, 2 / 3]);
    assert.equal(stats.end, comparison.observedAt);
    assert.equal(stats.lastValidObservedAt, latest.observation.observedAt);
    await citation(stats.url, [name, '31 cm', '47 cm', '39 cm'], lang);

    const filtered = await call('search_observations', {
      region: 'nagano',
      min_elevation: latest.station.elevation,
      max_snow_depth: 47,
      min_snowfall: 11,
      period_hours: 3,
      lang,
    });
    assert.equal(filtered.total, 1);
    assert.equal(filtered.rows[0].station.id, id);
    assert.deepEqual(filtered.rows[0].snowfall, winner.reading);
    await citation(filtered.url, [name, '11 cm', '47 cm'], lang);
  }
}
