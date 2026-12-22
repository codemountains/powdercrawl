import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { Compression, PMTiles, tileIdToZxy, zxyToTileId } from 'pmtiles';
import { PNG } from 'pngjs';
import type { Position, Tile } from './extract.ts';

export const mapUrl = 'https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles';
export const demUrl = 'https://cyberjapandata.gsi.go.jp/xyz/dem_png/14';
export type Bounds = [west: number, south: number, east: number, north: number];
export const checksum = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

export function project([lon, lat]: Position, z: number): Position {
  const n = 2 ** z;
  return [((lon + 180) * n) / 360, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) * n) / 2];
}

function tiles(boxes: Bounds[], z: number) {
  const ids = new Set<number>();
  for (const [west, south, east, north] of boxes) {
    const [x0, y0] = project([west, north], z).map(Math.floor);
    const [x1, y1] = project([east, south], z).map(Math.floor);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) ids.add(zxyToTileId(z, x, y));
  }
  return Array.from(ids).sort((a, b) => a - b);
}

async function request(url: string, headers: Record<string, string> = {}) {
  for (let attempt = 0; ; attempt++) {
    await delay(160 * 2 ** attempt);
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(45000) });
    if (attempt < 3 && (response.status === 429 || response.status >= 500)) {
      await response.body?.cancel();
      continue;
    }
    return response;
  }
}

// PMTiles stores neighboring tiles close together. Read a bounded set of pages and
// pin the ETag throughout a run, including directory lookups.
export class GsiArchive {
  etag = '';
  private readonly pages = new Map<number, Uint8Array>();
  private readonly pageBytes = 1024 * 1024;
  getKey() {
    return mapUrl;
  }
  async getBytes(offset: number, length: number) {
    const bytes = new Uint8Array(length);
    for (let pos = offset; pos < offset + length; ) {
      const start = Math.floor(pos / this.pageBytes) * this.pageBytes;
      let page = this.pages.get(start);
      if (!page) {
        const response = await request(mapUrl, {
          Range: `bytes=${start}-${start + this.pageBytes - 1}`,
          ...(this.etag ? { 'If-Match': this.etag } : {}),
        });
        const tag = response.headers.get('etag');
        const range = response.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        if (
          response.status !== 206 ||
          !tag ||
          (this.etag && tag !== this.etag) ||
          !range ||
          Number(range[1]) !== start ||
          Number(range[2]) !== Math.min(start + this.pageBytes, Number(range[3])) - 1
        )
          throw Error(`Invalid or changed GSI range at ${start} (HTTP ${response.status})`);
        this.etag = tag;
        page = new Uint8Array(await response.arrayBuffer());
        if (page.length !== Number(range[2]) - start + 1) throw Error('Truncated GSI page');
        if (this.pages.size >= 32) this.pages.delete(this.pages.keys().next().value!);
        this.pages.set(start, page);
      }
      const part = page.subarray(pos - start, pos - start + offset + length - pos);
      if (!part.length) throw Error('Read past end of archive');
      bytes.set(part, pos - offset);
      pos += part.length;
    }
    return { data: bytes.buffer, etag: this.etag };
  }
}

type FileRecord = { file: string; sha256: string };
export type Snapshot = {
  map: string;
  dem: string;
  etag: string;
  fetched: string;
  coverage: string;
  national: boolean;
  files: FileRecord[];
};
export async function download(directory: string, boxes: Bounds[], national: boolean) {
  const source = new GsiArchive();
  const archive = new PMTiles(source, undefined, async (data, compression) => {
    if (compression === Compression.None) return data;
    if (compression !== Compression.Gzip) throw Error('Unexpected PMTiles compression');
    return Uint8Array.from(gunzipSync(new Uint8Array(data))).buffer;
  });
  const files: FileRecord[] = [];
  await mkdir(directory, { recursive: true });
  async function store(file: string, data: Uint8Array) {
    await writeFile(join(directory, file), data);
    files.push({ file, sha256: checksum(data) });
  }
  const header = await archive.getHeader();
  if (header.maxZoom < 16) throw Error('GSI archive lacks zoom 16');
  for (const z of [13, 16]) {
    const region: Bounds[] =
      z === 13 && national ? [[header.minLon, header.minLat, header.maxLon, header.maxLat]] : boxes;
    const ids = tiles(region, z);
    for (const id of ids) {
      const [, x, y] = tileIdToZxy(id);
      const tile = await archive.getZxy(z, x, y);
      if (!tile) continue;
      const raw = Buffer.from(tile.data);
      // The UTF-8 route type must occur in the protobuf dictionary.
      if (raw.includes('索道')) await store(`${z}-${x}-${y}.pbf`, raw);
    }
    console.log(`Z${z}: ${ids.length} tiles checked`);
  }
  for (const id of tiles(boxes, 14)) {
    const [, x, y] = tileIdToZxy(id);
    const response = await request(`${demUrl}/${x}/${y}.png`);
    if (response.status === 404) continue;
    if (!response.ok) throw Error(`DEM ${x}/${y}: HTTP ${response.status}`);
    await store(`14-${x}-${y}.png`, new Uint8Array(await response.arrayBuffer()));
  }
  const snapshot: Snapshot = {
    map: mapUrl,
    dem: demUrl,
    etag: source.etag,
    fetched: new Date().toISOString(),
    coverage: checksum(JSON.stringify(boxes)),
    national,
    files,
  };
  await writeFile(join(directory, 'snapshot.json'), JSON.stringify(snapshot, null, 2) + '\n');
}

export function elevation(point: Position, images: Map<string, PNG>): number | null {
  const [x, y] = project(point, 14).map((v) => Math.floor(v * 256));
  const image = images.get(`14-${x >> 8}-${y >> 8}.png`);
  if (!image) return null;
  const rgb = image.data.readUIntBE(((y % 256) * 256 + (x % 256)) * 4, 3);
  if (rgb === 0x800000) return null;
  return Math.round((rgb > 0x800000 ? rgb - 0x1000000 : rgb) / 100) || 0;
}

export async function loadSnapshot(directory: string, boxes: Bounds[]) {
  const snapshot: Snapshot = JSON.parse(await readFile(join(directory, 'snapshot.json'), 'utf8'));
  if (snapshot.map !== mapUrl || snapshot.dem !== demUrl || !snapshot.etag) throw Error('Invalid GSI sources');
  if (new Set(snapshot.files.map((f) => f.file)).size !== snapshot.files.length) throw Error('Duplicate snapshot tile');
  if (snapshot.coverage !== checksum(JSON.stringify(boxes))) throw Error('Coverage changed. Download a new snapshot.');
  const images = new Map<string, PNG>();
  const overview: Tile[] = [],
    detail: Tile[] = [];
  for (const { file, sha256 } of snapshot.files) {
    if (!/^(?:1[36]-\d+-\d+\.pbf|14-\d+-\d+\.png)$/.test(file)) throw Error('Unexpected tile name');
    const data = await readFile(join(directory, file));
    if (checksum(data) !== sha256) throw Error(`Corrupt tile ${file}`);
    if (file.endsWith('.png')) {
      const png = PNG.sync.read(data);
      if (png.width !== 256 || png.height !== 256) throw Error('Invalid DEM tile size');
      images.set(file, png);
    } else {
      const [z, x, y] = file.split('.')[0].split('-').map(Number);
      (z === 13 ? overview : detail).push({ z, x, y, data });
    }
  }
  return { snapshot, overview, detail, images };
}
