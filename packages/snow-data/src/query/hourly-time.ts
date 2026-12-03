import { HOUR } from '../jma/source.ts';

const freshFor = 90 * 60_000;
const delayedThrough = 120 * 60_000;
const publicationDelay = 55 * 60_000;
export const historyLimitHours = 336;

export function ageMinutes(observedAt: number | null | undefined, now: number) {
  return observedAt == null ? null : Math.floor((now - observedAt) / 60_000);
}

export function hourlyFreshness(observedAt: number, now: number) {
  if (now - observedAt <= freshFor) return 'fresh';
  if (now - observedAt <= delayedThrough) return 'delayed';
  return 'stale';
}

export function retainedAfter(now: number) {
  return now - historyLimitHours * HOUR;
}

export function expectedObservationHour(now: number) {
  return Math.floor((now - publicationDelay) / HOUR) * HOUR;
}

// Observations fall on the hour. Retention excludes its cutoff, while both
// freshness cutoffs are inclusive and only change the result one millisecond later.
export function hourlyWindowKey(now: number) {
  return [
    Math.floor(retainedAfter(now) / HOUR),
    Math.ceil((now - freshFor) / HOUR),
    Math.ceil((now - delayedThrough) / HOUR),
    expectedObservationHour(now) / HOUR,
  ].join('.');
}
