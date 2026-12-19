import { HOUR, JST } from '../jma/source.ts';

const publicationDelay = 55 * 60_000;
export const historyLimitHours = 336;
export const comparisonWindowHours = 2;

export function comparisonCutoff(now: number) {
  return now - comparisonWindowHours * HOUR;
}

export function retainedAfter(now: number) {
  return now - historyLimitHours * HOUR;
}

/**
 * A whole JST hour written as YYYY-MM-DDTHH:00, or as a returned time such as
 * 2026-12-18T21:00:00+09:00, so a time from one result can be passed to the next call.
 */
export const jstHourInput = /^(\d{4}-\d{2}-\d{2}T\d{2}:00)(?::00\+09:00)?$/;

export function parseJstHour(input: string) {
  const hour = jstHourInput.exec(input)?.[1];
  const time = hour === undefined ? Number.NaN : Date.parse(hour + ':00+09:00');
  if (!Number.isFinite(time) || formatJstHour(time) !== hour) {
    throw new RangeError('Use a whole JST hour in YYYY-MM-DDTHH:00 format.');
  }
  return time;
}

/** Writes a time as every result returns it: JST with its offset, such as 2026-12-18T21:00:00+09:00. */
export function jstTimestamp(time: number) {
  return new Date(time + JST).toISOString().slice(0, 19) + '+09:00';
}

export function formatJstHour(time: number) {
  return new Date(time + JST).toISOString().slice(0, 16);
}

/** The latest whole hour before time that falls at this JST hour of day, e.g. 21:00 the day before 06:00. */
export function latestJstHourBefore(time: number, hourOfDay: number) {
  const back = (((((time + JST) / HOUR - hourOfDay - 1) % 24) + 24) % 24) + 1;
  return time - back * HOUR;
}

export function expectedObservationHour(now: number) {
  return Math.floor((now - publicationDelay) / HOUR) * HOUR;
}

export function hourlyWindowKey(now: number) {
  return [
    Math.floor(retainedAfter(now) / HOUR),
    Math.ceil(comparisonCutoff(now) / HOUR),
    expectedObservationHour(now) / HOUR,
  ].join('.');
}
