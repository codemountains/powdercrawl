import assert from 'node:assert/strict';
import test from 'node:test';
import { reserveForecast } from '../../apps/worker/src/forecast/budget.ts';
import { database } from '../support/database.ts';

const migration = (file: string) => /^00(25|27)_forecast_/.test(file);
const now = Date.parse('2026-12-31T23:59:59.999Z');

test('racing requests share the last forecast slots across all models without partial charges or refunds', async (t) => {
  const db = await database(t, migration);
  const reserve = () => reserveForecast(db, now, 4, false, 'mcp');
  const races = await Promise.all(Array.from({ length: 12 }, reserve));
  assert.equal(races.filter((r) => r.allowed).length, 10);
  for (const r of races) {
    assert.ok(r.rowsRead > 0);
    assert.equal(r.rowsWritten, r.allowed ? 1 : 0);
  }
  assert.deepEqual(
    await db.prepare('SELECT minute_calls,hour_calls,day_calls,month_calls FROM forecast_budget').first(),
    {
      minute_calls: 40,
      hour_calls: 40,
      day_calls: 40,
      month_calls: 40,
    },
  );
  assert.equal((await reserveForecast(db, now, 1, false, 'mcp')).allowed, false);
  assert.equal((await reserveForecast(db, now + 1, 4, false, 'mcp')).allowed, true);
  // A request delayed since the previous month joins the newest windows.
  assert.equal((await reserve()).allowed, true);
  assert.deepEqual(
    await db.prepare('SELECT minute_calls,hour_calls,day_calls,month_calls FROM forecast_budget').first(),
    {
      minute_calls: 8,
      hour_calls: 8,
      day_calls: 8,
      month_calls: 8,
    },
  );
  assert.equal((await reserveForecast(db, now, 33, false, 'mcp')).allowed, false);
  assert.equal((await reserveForecast(db, now, 32, false, 'mcp')).allowed, true);
  assert.equal((await reserveForecast(db, now + 1, 1, false, 'mcp')).allowed, false);
});

test('staging and production reject an overrun in any one window and reset on the next UTC boundary', async (t) => {
  const db = await database(t, migration);
  for (const production of [false, true]) {
    const [minute, hour, day, month] = production ? [240, 2000, 8000, 248000] : [40, 400, 800, 24800];
    for (const [field, limit, next] of [
      ['minute_calls', minute, '2026-12-31T12:01:00Z'],
      ['hour_calls', hour, '2026-12-31T13:00:00Z'],
      ['day_calls', day, '2026-12-31T00:00:00Z'],
      ['month_calls', month, '2027-01-01T00:00:00Z'],
    ] as const) {
      const at = Date.parse(next);
      await db
        .prepare('UPDATE forecast_budget SET minute_at = ?,minute_calls=0,hour_calls=0,day_calls=0,month_calls=0')
        .bind(at - 60000)
        .run();
      await db
        .prepare(`UPDATE forecast_budget SET ${field} = ?`)
        .bind(limit - 3)
        .run();
      const charge = async (time: number, calls: number) =>
        (await reserveForecast(db, time, calls, production, 'mcp')).allowed;
      assert.equal(await charge(at - 1, 4), false);
      assert.equal(await charge(at - 1, 3), true);
      assert.equal(await charge(at - 1, 1), false);
      assert.equal(await charge(at, 1), true);
      assert.equal(await db.prepare(`SELECT ${field} FROM forecast_budget`).first(field), 1);
    }
  }
});

test('the UTC reset rolls over only elapsed forecast windows', async (t) => {
  const db = await database(t, migration);
  const charge = async (iso: string) =>
    assert.equal((await reserveForecast(db, Date.parse(iso), 1, false, 'mcp')).allowed, true);
  await charge('2028-02-28T23:59:59Z');
  await charge('2028-02-29T00:00:00Z');
  await charge('2028-02-29T14:59:59Z');
  await charge('2028-02-29T15:00:00Z');
  await charge('2028-02-29T15:01:00Z');
  assert.deepEqual(
    await db.prepare('SELECT minute_calls,hour_calls,day_calls,month_calls FROM forecast_budget').first(),
    {
      minute_calls: 1,
      hour_calls: 2,
      day_calls: 4,
      month_calls: 5,
    },
  );
});

test('daily and hourly calls share the budget to the tenth without accumulating rounding errors', async (t) => {
  const db = await database(t, migration);
  for (let i = 0; i < 9; i++) assert.ok((await reserveForecast(db, now, 4.4, false, 'mcp')).allowed);
  assert.equal((await reserveForecast(db, now, 1.1, false, 'mcp')).allowed, false);
  assert.deepEqual(
    await db.prepare('SELECT minute_calls,hour_calls,day_calls,month_calls FROM forecast_budget').first(),
    { minute_calls: 39.6, hour_calls: 39.6, day_calls: 39.6, month_calls: 39.6 },
  );
});

test('invalid or excessive charges cannot create credit or bypass an empty window', async (t) => {
  const db = await database(t, migration);
  for (const invalid of [0, -2, 0.5, 1.01, Number.NaN])
    await assert.rejects(reserveForecast(db, now, invalid, false, 'mcp'), RangeError);
  assert.equal((await reserveForecast(db, now, 41, false, 'mcp')).allowed, false);
  assert.equal((await reserveForecast(db, now, 40, false, 'mcp')).allowed, true);
});

test('web pages stop at their hourly and daily share while MCP can spend the rest', async (t) => {
  const db = await database(t, migration);
  for (const production of [false, true]) {
    const [webHour, webDay] = production ? [1500, 6000] : [300, 600];
    for (const [field, limit, next] of [
      ['web_hour_calls', webHour, '2026-12-31T13:00:00Z'],
      ['web_day_calls', webDay, '2027-01-01T00:00:00Z'],
    ] as const) {
      const at = Date.parse(next);
      await db
        .prepare(
          `UPDATE forecast_budget SET minute_at=?,minute_calls=0,hour_calls=0,day_calls=0,month_calls=0,web_hour_calls=0,web_day_calls=0`,
        )
        .bind(at - 60000)
        .run();
      await db
        .prepare(`UPDATE forecast_budget SET ${field} = ?`)
        .bind(limit - 4.4)
        .run();
      const charge = async (time: number, surface: 'web' | 'mcp') =>
        (await reserveForecast(db, time, 4.4, production, surface)).allowed;
      const used = () => db.prepare(`SELECT ${field} FROM forecast_budget`).first(field);
      assert.equal(await charge(at - 1, 'web'), true);
      assert.equal(await charge(at - 1, 'web'), false);
      assert.equal(await charge(at - 1, 'mcp'), true);
      assert.equal(await used(), limit);
      assert.equal(await charge(at, 'mcp'), true);
      assert.equal(await used(), 0);
      assert.equal(await charge(at, 'web'), true);
      assert.equal(await used(), 4.4);
    }
  }
});
