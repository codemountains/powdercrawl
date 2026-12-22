import { distance } from './match.ts';

export type Endpoint = [longitude: number, latitude: number, elevation: number];

const maxPoints = 4;
const horizontalMeters = 150;
const verticalMeters = 50;
const precisionMeters = 1e-6;

function compare(a: Endpoint, b: Endpoint) {
  return b[2] - a[2] || a[0] - b[0] || a[1] - b[1];
}

function horizontal(a: Endpoint, b: Endpoint) {
  return distance([a[0], a[1]], [b[0], b[1]]);
}

function extremes(points: Endpoint[]) {
  if (points.length < 2) return points;
  const highest = points.filter((p) => p[2] === points[0][2]);
  const lowest = points.filter((p) => p[2] === points.at(-1)![2]);
  let pair: Endpoint[] = [];
  let longest = -1;
  for (const top of highest) {
    for (const base of lowest) {
      if (top === base) continue;
      const gap = horizontal(top, base);
      if (gap > longest) {
        longest = gap;
        pair = [top, base];
      }
    }
  }
  return pair;
}

function clearance(point: Endpoint, selected: Endpoint[]) {
  let nearest = Infinity;
  for (const other of selected) {
    const gap = horizontal(point, other);
    if (gap + precisionMeters < horizontalMeters && Math.abs(point[2] - other[2]) < verticalMeters) return -1;
    nearest = Math.min(nearest, gap);
  }
  return nearest;
}

export function selectEndpoints(candidates: Endpoint[], fixed: Endpoint[] = []): Endpoint[] {
  // Confirmed points take precedence at shared coordinates. Sort before
  // deduplication so input order cannot affect elevation or distance ties.
  const seen = new Set<string>();
  function unique([lon, lat]: Endpoint) {
    const key = `${lon},${lat}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }
  const confirmed = fixed.toSorted(compare).filter(unique);
  const points = candidates.toSorted(compare).filter(unique);
  const selected = confirmed.length ? confirmed : extremes(points);

  // Greedy farthest-point sampling spreads out the remaining points. It
  // does not maximize the area of the resulting polygon.
  while (selected.length < maxPoints) {
    let best: Endpoint | undefined;
    let farthest = -1;
    for (const point of points) {
      const gap = clearance(point, selected);
      if (gap > farthest) {
        best = point;
        farthest = gap;
      }
    }
    if (!best) break;
    selected.push(best);
  }
  return selected.sort(compare);
}
