export const jma = 'https://www.data.jma.go.jp/stats/data/mdrr/';
export const kinds = ['snc', 'sndall', 'mxsnc', 'preall', 'mxtemsadext', 'mntemsadext', 'mxwsp', 'gust'] as const;
export type Kind = (typeof kinds)[number];
export const HOUR = 3_600_000;
export const JST = 9 * HOUR;
export const DAY = 24 * HOUR;
export type DailyKind = 'mxsnc' | 'sndall';
export type DailyCsvKind = DailyKind | 'predaily';
const dirs: Record<Kind, string> = {
  snc: 'snc',
  sndall: 'snc',
  mxsnc: 'snc',
  preall: 'pre',
  mxtemsadext: 'tem',
  mntemsadext: 'tem',
  mxwsp: 'wind',
  gust: 'wind',
};

export function sourceUrl(kind: Kind, hour: number): string {
  const stamp = new Date(hour + JST).toISOString().slice(0, 16).replace(/[-T:]/g, '');
  return `${jma}${dirs[kind]}_rct/alltable/${kind}00_${stamp}.csv`;
}

export function jstDayStart(time: number): number {
  return Math.floor((time + JST) / DAY) * DAY - JST;
}

export function dailySourceUrl(kind: DailyCsvKind, day: number): string {
  const mmdd = new Date(day + JST).toISOString().slice(5, 10).replace('-', '');
  const dir = kind === 'predaily' ? 'pre' : 'snc';
  return `${jma}${dir}_rct/alltable/${kind}${mmdd}.csv`;
}

// JMA's published CSV download calendar hides the three snow products May–October.
// Accept real files throughout the year. Only a documented-season 404/410 is a suspension.
export function canBeSuspended(kind: Kind, hour: number): boolean {
  const month = new Date(hour + JST).getUTCMonth() + 1;
  return dirs[kind] === 'snc' && month >= 5 && month < 11;
}
