import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { Position, Tile } from './extract.ts';
import { type Bounds, project } from './gsi.ts';

type Obstruction = 'building' | 'water';
type Polygon = { kind: Obstruction; extent: number; rings: { x: number; y: number }[][] };
type Mark = { name: string; position: Position };
export type TerrainMap = {
  labels: (bounds: Bounds) => string[];
  marks?: (bounds: Bounds) => Mark[];
  obstruction: (point: Position) => Obstruction | null;
};

// Count crossings across all closed rings of one MVT feature, so holes and
// disjoint parts both work. Reject points on the edges as well.
function contains({ rings }: Polygon, x: number, y: number) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1],
        b = ring[i];
      if (y < Math.min(a.y, b.y) || y > Math.max(a.y, b.y)) continue;
      if (a.y === b.y) {
        if (x >= Math.min(a.x, b.x) && x <= Math.max(a.x, b.x)) return true;
        continue;
      }
      const crossing = a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y);
      if (crossing === x) return true;
      if (crossing > x && y < Math.max(a.y, b.y)) inside = !inside;
    }
  }
  return inside;
}

export function terrainMap(detail: Tile[]): TerrainMap {
  const labels = new Map<string, Mark>();
  const tiles = new Map<number, Polygon[]>();
  const zoom = 16;
  const key = (x: number, y: number) => x * 2 ** zoom + y;
  for (const { x, y, z, data } of detail) {
    if (z !== zoom) throw Error('Expected zoom 16 terrain tiles');
    const layers = new VectorTile(new PbfReader(data)).layers;
    const anno = layers.Anno;
    // 531 is a land-use name, not the boundary of the named facility.
    for (let i = 0; anno && i < anno.length; i++) {
      const f = anno.feature(i);
      const { vt_code, vt_text } = f.properties;
      if (f.type !== 1 || vt_code !== 531 || typeof vt_text !== 'string' || !/スキー|スノー|ゲレンデ/.test(vt_text))
        continue;
      const geometry = f.toGeoJSON(x, y, z).geometry;
      if (geometry.type === 'Point') {
        const [lon, lat] = geometry.coordinates;
        const position: Position = [+lon.toFixed(6), +lat.toFixed(6)];
        // Neighbouring tiles can repeat a mark in their drawing buffers.
        labels.set(JSON.stringify([vt_text, ...position]), { name: vt_text, position });
      }
    }
    const polygons: Polygon[] = [];
    for (const [layer, kind] of [
      [layers.BldA, 'building'],
      [layers.WA, 'water'],
    ] as const) {
      for (let i = 0; layer && i < layer.length; i++) {
        const f = layer.feature(i);
        if (f.type === 3) polygons.push({ kind, extent: layer.extent, rings: f.loadGeometry() });
      }
    }
    tiles.set(key(x, y), polygons);
  }
  const ordered = [...labels.values()].sort((a, b) =>
    a.name === b.name ? a.position[0] - b.position[0] || a.position[1] - b.position[1] : a.name < b.name ? -1 : 1,
  );
  const marks = ([w, s, e, n]: Bounds) =>
    ordered.filter(({ position: [lon, lat] }) => w <= lon && lon <= e && s <= lat && lat <= n);
  return {
    marks,
    labels(bounds) {
      return [...new Set(marks(bounds).map((m) => m.name))];
    },
    obstruction(point) {
      const [x, y] = project(point, zoom);
      const u = Math.floor(x),
        v = Math.floor(y);
      // Only consult the owning tile. A missing tile gives no evidence either way.
      for (const polygon of tiles.get(key(u, v)) ?? []) {
        if (contains(polygon, (x - u) * polygon.extent, (y - v) * polygon.extent)) return polygon.kind;
      }
      return null;
    },
  };
}
