import { DAY, HOUR, jstDayStart } from './source.ts';

// JMA updates the daily report at these JST hours. The daily Cron in apps/worker/wrangler.jsonc
// runs at each of them and at the hourly checks between the morning release and 13 JST.
export const dailyReleaseHours = [1, 5, 13, 19];
/** The morning release also publishes the season total through yesterday. */
export const morningReleaseHour = 5;

export function jstHour(now: number) {
  return Math.floor((now - jstDayStart(now)) / HOUR);
}

export function isDailyReleaseHour(now: number): boolean {
  return dailyReleaseHours.includes(jstHour(now));
}

/**
 * The report day a daily Cron run checks, and the release slot it checks for.
 * 01 JST is the final update for the same report as the preceding 05/13/19 slots.
 * The hours after the morning release recheck earlier days against that release.
 */
export function dailyCheck(now: number): { day: number; checkedFor: number } {
  const today = jstDayStart(now);
  const hour = jstHour(now);
  const release = dailyReleaseHours.includes(hour);
  if (!release && (hour <= morningReleaseHour || hour > 12)) throw new RangeError('Unexpected daily collection hour');
  const daysAgo = release ? (hour === 1 ? 2 : 1) : hour - morningReleaseHour;
  return { day: today - daysAgo * DAY, checkedFor: today + (release ? hour : morningReleaseHour) * HOUR };
}
