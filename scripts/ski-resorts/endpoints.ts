import { distance } from './match.ts';

export type Endpoint = [longitude: number, latitude: number, elevation: number];
export type Pair = [] | [Endpoint, Endpoint];

export function selectEndpoints(candidates: Endpoint[]): Pair {
  // Visit tied elevations in coordinate order so equal distances have a stable winner.
  const points = candidates
    .filter((point) => point.every(Number.isFinite))
    .sort((a, b) => b[2] - a[2] || a[0] - b[0] || a[1] - b[1]);
  if (points.length < 2 || points[0][2] === points.at(-1)![2]) return [];
  const highest = points.filter((p) => p[2] === points[0][2]);
  const lowest = points.filter((p) => p[2] === points.at(-1)![2]);
  let pair: Pair = [];
  let longest = 0;
  for (const top of highest) {
    for (const base of lowest) {
      const gap = distance([top[0], top[1]], [base[0], base[1]]);
      if (gap > longest) {
        longest = gap;
        pair = [top, base];
      }
    }
  }
  return pair;
}
