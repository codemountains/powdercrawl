import assert from 'node:assert/strict';
import test from 'node:test';
import { decode, viewport, windField } from '../../apps/worker/public/weather-map/fields.js';

test('wind components use east and north on a north-up map and stop at gaps', () => {
  // Center the 48 px viewport over Japan. The single arrow starts at (24,24).
  const zoom = 5;
  const world = 512 * 2 ** zoom;
  const view = viewport({
    getZoom: () => zoom,
    project: () => ({
      x: 24 - (world * 138) / 360,
      y: 24 + (world * Math.asinh(Math.tan((36 * Math.PI) / 180))) / (2 * Math.PI),
    }),
    getContainer: () => ({ clientWidth: 48, clientHeight: 48 }),
  });
  assert.ok(Math.abs(view.x(138) - 24) < 1e-8);
  assert.ok(Math.abs(view.lat(24) - 36) < 1e-8);
  const points: number[][] = [];
  const ctx = {
    moveTo() {},
    lineTo(x: number, y: number) {
      points.push([x, y]);
    },
    beginPath() {},
    stroke() {},
  };
  const meta = { width: 2, height: 2, fields: ['v', 'u'] };
  const bytes = Float32Array.from([3, 3, 3, 3, 4, 4, 4, 4]);
  windField(ctx, view, decode(meta, bytes.buffer), false, []);
  const [east, north] = points[0];
  assert.ok(east > 24 && north < 24);
  assert.ok(Math.abs((east - 24) / (24 - north) - 4 / 3) < 1e-6);
  points.length = 0;
  bytes[0] = Number.NaN;
  windField(ctx, view, decode(meta, bytes.buffer), false, []);
  assert.deepEqual(points, []);
  assert.throws(() => decode(meta, bytes.buffer.slice(4)), /Invalid grid size/);
});
