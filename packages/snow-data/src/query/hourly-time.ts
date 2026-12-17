import { HOUR } from '../jma/source.ts';

const publicationDelay = 55 * 60_000;
export const historyLimitHours = 336;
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

export function hourlyWindowKey(now: number) {
  return [
    Math.floor(retainedAfter(now) / HOUR),
    Math.ceil(comparisonCutoff(now) / HOUR),
    expectedObservationHour(now) / HOUR,
  ].join('.');
}
