import { DAY, HOUR, JST, jstDayStart } from '@powdercrawl/snow-data/jma/source';
import { dailyHistoryLimitDays } from '@powdercrawl/snow-data/query';
import { historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';

const limits = new Map([
  ['hourly', historyLimitHours],
  ['upper-air', 14],
  ['upper-air-wis2', 14],
  ['daily', dailyHistoryLimitDays],
  ['predaily', 7],
  ['season', 7],
  // JMA removes each AMeDAS map about eight days after its last update.
  ['amedas', (7 * DAY) / HOUR],
]);

export function planRange(dataset: string, start: string, end: string, now = Date.now()): number[] {
  const limit = limits.get(dataset);
  if (limit === undefined) {
    throw new RangeError(
      `Unknown dataset ${JSON.stringify(dataset)}. Choose hourly, daily, predaily, season, amedas or upper-air / upper-air-wis2.`,
    );
  }
  const sounding = dataset === 'upper-air' || dataset === 'upper-air-wis2';
  const hourly = dataset === 'hourly' || dataset === 'amedas' || sounding;
  const step = sounding ? 12 * HOUR : hourly ? HOUR : DAY;
  const today = jstDayStart(now);
  const last = hourly ? Math.floor(now / step) * step : today - DAY;
  const first = last - (limit - 1) * step;
  const format = (time: number) => new Date(time + JST).toISOString().slice(0, hourly ? 16 : 10);
  const window = `Supported ${dataset} range is ${format(first)} through ${format(last)} JST (inclusive).`;
  const parse = (input: string) => {
    const time = Date.parse(input + (hourly ? ':00+09:00' : 'T00:00:00+09:00'));
    if (!Number.isFinite(time) || format(time) !== input || (hourly && time % step !== 0)) {
      const pattern = hourly ? 'YYYY-MM-DDTHH:00' : 'YYYY-MM-DD';
      throw new RangeError(`Invalid ${dataset} date ${JSON.stringify(input)}. Use ${pattern}. ${window}`);
    }
    return time;
  };
  const from = parse(start);
  const to = parse(end);
  if (from > to) throw new RangeError(`Start ${start} must be on or before end ${end}. ${window}`);
  if (from < first || to > last) {
    throw new RangeError(`Requested ${dataset} range ${start} through ${end} exceeds the backfill window. ${window}`);
  }
  return Array.from({ length: (to - from) / step + 1 }, (_, index) => from + index * step);
}
