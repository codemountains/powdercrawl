export const jma = "https://www.data.jma.go.jp/stats/data/mdrr/";
export const kinds = [
  "snc", "sndall", "mxsnc", "preall", "mxtemsadext", "mntemsadext", "mxwsp", "gust",
] as const;
export type Kind = typeof kinds[number];
export const HOUR = 3_600_000;
export const JST = 9 * HOUR;
const dirs: Record<Kind, string> = {
  snc: "snc", sndall: "snc", mxsnc: "snc", preall: "pre",
  mxtemsadext: "tem", mntemsadext: "tem", mxwsp: "wind", gust: "wind",
};

export function sourceUrl(kind: Kind, hour: number): string {
  const stamp = new Date(hour + JST).toISOString().slice(0, 16).replace(/[-T:]/g, "");
  return `${jma}${dirs[kind]}_rct/alltable/${kind}00_${stamp}.csv`;
}

// JMA's published CSV download calendar hides the three snow products May–October.
// Accept real files throughout the year. Only a documented-season 404/410 is a suspension.
export function canBeSuspended(kind: Kind, hour: number): boolean {
  const month = new Date(hour + JST).getUTCMonth() + 1;
  return dirs[kind] === "snc" && month >= 5 && month < 11;
}
