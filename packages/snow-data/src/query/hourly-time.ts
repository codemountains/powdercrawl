import { HOUR } from '../jma/source.ts';

// History includes early publications immediately and shows a gap once the fallback is due.
const publicationDelay = 55 * 60_000;
export const historyLimitHours = 336;
// Rankings and observation searches compare only a reference hour at most this old.
export const comparisonWindowHours = 2;

export function comparisonCutoff(now: number) {
  return now - comparisonWindowHours * HOUR;
}

export function retainedAfter(now: number) {
  return now - historyLimitHours * HOUR;
}

export function expectedObservationHour(now: number) {
  return Math.floor((now - publicationDelay) / HOUR) * HOUR;
}

// Observations fall on the hour. Retention excludes its cutoff, while
// rankings and observation searches include readings exactly at their cutoff.
export function hourlyWindowKey(now: number) {
  return [
    Math.floor(retainedAfter(now) / HOUR),
    Math.ceil(comparisonCutoff(now) / HOUR),
    expectedObservationHour(now) / HOUR,
  ].join('.');
}
