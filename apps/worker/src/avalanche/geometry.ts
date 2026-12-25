import type { Area } from './provider';

type Position = { latitude: number; longitude: number };

// GeoJSON positions are [longitude, latitude]. Count eastward crossings, counting a
// shared vertex only once. A point on any edge requires an explicit region choice.
function ringPosition(ring: number[][], { latitude: y, longitude: x }: Position) {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1];
    const [bx, by] = ring[i];
    if (y < Math.min(ay, by) || y > Math.max(ay, by)) continue;
    const cross = (x - ax) * (by - ay) - (y - ay) * (bx - ax);
    if (
      Math.abs(cross) <= 1e-12 * (Math.abs(by - ay) + Math.abs(bx - ax)) &&
      x >= Math.min(ax, bx) &&
      x <= Math.max(ax, bx)
    )
      return 'edge';
    const straddles = ay > y !== by > y;
    const crossesEast = by > ay ? cross < 0 : cross > 0;
    if (straddles && crossesEast) inside = !inside;
  }
  return inside ? 'inside' : 'outside';
}

function polygonPosition([outer, ...holes]: number[][][], point: Position) {
  const position = ringPosition(outer, point);
  if (position !== 'inside') return position;
  for (const hole of holes) {
    const side = ringPosition(hole, point);
    if (side === 'edge') return side;
    if (side === 'inside') return 'outside';
  }
  return 'inside';
}

export function containingAreas(areas: Area[], point: Position) {
  const codes = new Set<string>();
  let onBoundary = false;
  for (const { code, geometry } of areas) {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    for (const polygon of polygons) {
      const side = polygonPosition(polygon, point);
      if (side === 'edge') onBoundary = true;
      if (side !== 'outside') codes.add(code);
    }
  }
  return { codes, onBoundary };
}
