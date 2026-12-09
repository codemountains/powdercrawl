import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { localWorker } from '../support/local-worker.mjs';

export async function verifyHistoricalWeatherCron() {
  const cron = '3 18,20 * * *';
  const first = Date.parse('2026-12-08T03:03:00+09:00');
  const retry = Date.parse('2026-12-08T05:03:00+09:00');
  const day = Date.parse('2026-12-07T00:00:00+09:00');
  const csv = await readFile(new URL('../fixtures/jma/20261207-obsdl.csv', import.meta.url));
  const requests = [];
  const { db, runtime, scheduled } = await localWorker(
    (request) => {
      requests.push(request.url);
      if (requests.length === 1) return Response.redirect('https://redirect.invalid/weather.csv');
      return new Response(csv);
    },
    undefined,
    { now: first },
  );
  try {
    await db.prepare("UPDATE stations SET is_active=0 WHERE id NOT IN ('14163','48141')").run();
    const marker = db.prepare('SELECT COUNT(*) AS n FROM obsdl_days WHERE day=?').bind(day);
    await assert.rejects(scheduled(cron, first), /Cron .* failed/);
    assert.equal(await marker.first('n'), 0);
    await scheduled(cron, retry);
    assert.equal(await marker.first('n'), 1);
    assert.equal(
      await db
        .prepare('SELECT sum(json_array_length(readings)) AS hours FROM obsdl_station_days WHERE day=?')
        .bind(day)
        .first('hours'),
      48,
    );
    await scheduled(cron, retry);
    assert.deepEqual(requests, Array(2).fill('https://www.data.jma.go.jp/risk/obsdl/show/table'));
  } finally {
    await runtime.dispose();
  }
}
