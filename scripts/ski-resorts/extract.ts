import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

export type Tile = { x: number; y: number; z: number; data: Uint8Array };
export type Position = [longitude: number, latitude: number];
type Line = { coordinates: Position[]; incomplete: boolean; suspended: boolean };

type Point = { x: number; y: number };
type Vertex = Point & {
  border: boolean;
  interior: boolean;
  edges: Map<Vertex, boolean>;
};

// Keep only the part inside the tile. GSI tiles include a drawing buffer on all four sides.
function clip(a: Point, b: Point, extent: number) {
  let start = 0;
  let end = 1;
  for (const axis of ['x', 'y'] as const) {
    const delta = b[axis] - a[axis];
    if (delta === 0) {
      if (a[axis] < 0 || a[axis] > extent) return;
      continue;
    }
    const low = -a[axis] / delta;
    const high = (extent - a[axis]) / delta;
    start = Math.max(start, Math.min(low, high));
    end = Math.min(end, Math.max(low, high));
  }
  if (start >= end) return;
  const at = (t: number) => ({
    x: Math.round(a.x + (b.x - a.x) * t),
    y: Math.round(a.y + (b.y - a.y) * t),
  });
  return [at(start), at(end)];
}

function compare(a: Point, b: Point) {
  return a.x - b.x || a.y - b.y;
}

// RailCL also splits straight runs inside tiles. Require a deflection under ten
// degrees, allowing for integer rounding on short segments near the cut.
function continues(a: Point, v: Vertex, b: Point, extent: number) {
  const dx = (a.x - v.x) * (b.x - v.x);
  const dy = (a.y - v.y) * (b.y - v.y);
  const opposite = (v.x % extent === 0 && dx < 0) || (v.y % extent === 0 && dy < 0);
  if (v.border && !opposite) return false;
  const lengths = Math.hypot(a.x - v.x, a.y - v.y) * Math.hypot(b.x - v.x, b.y - v.y);
  return dx + dy < -Math.cos(Math.PI / 18) * lengths;
}

// Adjacent tiles can round a seam intersection to two consecutive grid points.
// Reconcile only isolated pairs on the same border, keeping the smaller point.
function joinBorders(vertices: Map<string, Vertex>, ordered: Vertex[], extent: number) {
  function neighbor({ x, y }: Vertex) {
    const nearby: Vertex[] = [];
    for (const d of [-1, 1]) {
      const vertical = x % extent === 0 && vertices.get(`${x},${y + d}`);
      const horizontal = y % extent === 0 && vertices.get(`${x + d},${y}`);
      if (vertical) nearby.push(vertical);
      if (horizontal) nearby.push(horizontal);
    }
    return nearby.length === 1 ? nearby[0] : undefined;
  }
  for (const v of ordered) {
    if (!v.border || v.edges.size !== 1) continue;
    const other = neighbor(v);
    if (!other || compare(v, other) >= 0 || other.edges.size !== 1 || neighbor(other) !== v) continue;
    const [a] = v.edges.keys();
    const [[b, suspended]] = other.edges;
    if (!continues(a, v, b, extent)) continue;
    other.edges.delete(b);
    b.edges.delete(other);
    b.edges.set(v, suspended);
    v.edges.set(b, suspended);
  }
}

function position({ x, y }: Point, size: number): Position {
  return [(360 * x) / size - 180, (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / size)))];
}

export function extractLines(tiles: Tile[]): Line[] {
  if (!tiles.length) return [];
  const zoom = tiles[0].z;
  const vertices = new Map<string, Vertex>();
  let extent: number | undefined;
  for (const tile of tiles) {
    if (tile.z !== zoom) throw new Error('Cannot join RailCL tiles at different zoom levels');
    const layer = new VectorTile(new PbfReader(tile.data)).layers.RailCL;
    if (!layer) continue;
    extent ??= layer.extent;
    if (extent !== layer.extent || extent <= 0) throw new Error('Inconsistent RailCL tile extent');

    // Match on the integer world grid before projecting. An MVT feature ID is local to its layer.
    function vertex(point: Point): Vertex {
      const x = tile.x * layer.extent + point.x;
      const y = tile.y * layer.extent + point.y;
      const key = `${x},${y}`;
      let v = vertices.get(key);
      if (!v) {
        const border = x % layer.extent === 0 || y % layer.extent === 0;
        v = { x, y, border, interior: false, edges: new Map() };
        vertices.set(key, v);
      }
      return v;
    }

    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      const { vt_rtcode, vt_sngldbl, vt_railstate } = feature.properties;
      if (feature.type !== 2 || vt_rtcode !== '索道' || vt_sngldbl === '駅部分') continue;
      for (const path of feature.loadGeometry()) {
        for (let j = 1; j < path.length; j++) {
          const segment = clip(path[j - 1], path[j], extent);
          if (!segment) continue;
          const a = vertex(segment[0]);
          const b = vertex(segment[1]);
          if (a === b) continue;
          if (j > 1 && !a.border) a.interior = true;
          const suspended = vt_railstate === '運休中' || a.edges.get(b) === true;
          a.edges.set(b, suspended);
          b.edges.set(a, suspended);
        }
      }
    }
  }
  if (!extent) return [];
  const size = extent * 2 ** zoom;
  const ordered = [...vertices.values()].sort(compare);
  joinBorders(vertices, ordered, extent);
  const through = new Set<Vertex>();
  const ends = new Set<Vertex>();
  for (const v of ordered) {
    if (v.edges.size === 1 && !v.border) ends.add(v);
    if (v.edges.size !== 2) continue;
    const [a, b] = v.edges.keys();
    if (v.interior || continues(a, v, b, extent)) through.add(v);
  }

  const lines: Line[] = [];
  function trace(start: Vertex) {
    for (const neighbor of [...start.edges.keys()].sort(compare)) {
      if (!start.edges.has(neighbor)) continue;
      const coordinates = [position(start, size)];
      let suspended = false;
      let v = start;
      let next: Vertex | undefined = neighbor;
      while (next) {
        suspended ||= v.edges.get(next) === true;
        v.edges.delete(next);
        next.edges.delete(v);
        v = next;
        coordinates.push(position(v, size));
        if (!through.has(v)) break;
        next = v.edges.keys().next().value;
      }
      lines.push({ coordinates, incomplete: !ends.has(start) || !ends.has(v), suspended });
    }
  }
  for (const v of ordered) if (!through.has(v)) trace(v);
  // Any remaining edges form closed loops without identifiable terminals.
  for (const v of ordered) if (v.edges.size) trace(v);
  return lines;
}
