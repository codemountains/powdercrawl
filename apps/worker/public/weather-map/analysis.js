import { bounds } from './fields.js';

// JMA supplies even zooms only. A MapLibre world is 512 px at zoom zero
// and a JMA tile is 256 px. Never request tiles outside Japan.
export async function loadSnow(view, time, fetchFile) {
  const z = Math.max(4, Math.min(10, 2 * Math.floor(Math.log2(view.world / 256) / 2)));
  const size = view.world / 2 ** z;
  const col = (x) => Math.floor((x - view.left) / size);
  const row = (y) => Math.floor((y - view.top) / size);
  const [west, south, east, north] = bounds;
  const directory = 'snow/' + time.slice(0, 13).replace(/[-T]/g, '') + '/';
  const requests = [];
  const mask = fetchFile(directory + 'mask.geojson', (response) => response.json());
  for (let y = row(Math.max(0, view.y(north))); y <= row(Math.min(view.height, view.y(south))); y++) {
    for (let x = col(Math.max(0, view.x(west))); x <= col(Math.min(view.width, view.x(east))); x++) {
      const image = fetchFile(directory + z + '/' + x + '/' + y + '.png', async (response) =>
        response.status === 204 ? null : createImageBitmap(await response.blob()),
      );
      requests.push(image.then((bitmap) => ({ x, y, bitmap })));
    }
  }
  const tiles = await Promise.all(requests);
  return { z, tiles, mask: await mask };
}

export function paintSnow(ctx, view, { z, tiles, mask }) {
  const [west, south, east, north] = bounds;
  const size = view.world / 2 ** z;
  ctx.save();
  ctx.beginPath();
  ctx.rect(view.x(west), view.y(north), view.x(east) - view.x(west), view.y(south) - view.y(north));
  ctx.clip();
  ctx.fillStyle = '#76767d';
  ctx.globalAlpha = 0.75;
  for (const { x, y, bitmap } of tiles) {
    if (bitmap === null) continue; // Explicitly empty JMA tile.
    const left = Math.round(view.left + x * size);
    const top = Math.round(view.top + y * size);
    const width = Math.round(view.left + (x + 1) * size) - left;
    const height = Math.round(view.top + (y + 1) * size) - top;
    if (bitmap) ctx.drawImage(bitmap, left, top, width, height);
    else ctx.fillRect(left, top, width, height);
  }
  // JMA's no-data mask includes the sea. Its exterior ring crosses the
  // antimeridian, so project longitudes without wrapping them into [-180,180].
  ctx.globalAlpha = 0.25;
  for (const { geometry } of mask?.features ?? []) {
    const polygons = geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates];
    for (const polygon of polygons) {
      ctx.beginPath();
      for (const ring of polygon) {
        for (let i = 0; i < ring.length; i++) {
          const [lon, lat] = ring[i];
          const x = view.x(lon),
            y = view.y(lat);
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        }
        ctx.closePath();
      }
      ctx.fill('evenodd');
    }
  }
  ctx.restore();
}
