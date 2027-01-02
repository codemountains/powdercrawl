// The map stays north-up, in Web Mercator. Forecast grids use evenly spaced
// latitude rows, while the JMA tiles and the screen use Mercator rows.
export const bounds = [122, 20, 154, 46];
export const analysisScale = {
  // JMA legend_normal_snowf03h.svg, lower bounds in centimetres.
  breaks: [3, 5, 10, 15, 20, 25, 30],
  colors: ['#f0f0f8', '#a0d2ff', '#218cff', '#0041ff', '#fff500', '#ff9900', '#ff2800', '#b40068'],
};
export const forecastScale = {
  breaks: [0.1, 0.5, 1, 2, 5, 10, 20],
  colors: ['#d6f2ff', '#80e5fa', '#23badf', '#3479f1', '#7656dd', '#cc4bc2', '#fc7971', '#ffd251'],
};

const rad = Math.PI / 180;
const mercator = (lat) => Math.asinh(Math.tan(Math.max(-85, Math.min(85, lat)) * rad));
export function viewport(map) {
  const { x, y } = map.project([0, 0]);
  const world = 512 * 2 ** map.getZoom();
  return {
    width: map.getContainer().clientWidth,
    height: map.getContainer().clientHeight,
    x: (lon) => x + (lon * world) / 360,
    y: (lat) => y - (mercator(lat) * world) / (2 * Math.PI),
    lat: (py) => Math.atan(Math.sinh(((y - py) * 2 * Math.PI) / world)) / rad,
    world,
    left: x - world / 2,
    top: y - world / 2,
  };
}

export function prepare(canvas, view) {
  const scale = Math.min(window.devicePixelRatio, 2);
  const ctx = canvas.getContext('2d');
  const w = Math.round(view.width * scale);
  const h = Math.round(view.height * scale);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  } else ctx.clearRect(0, 0, view.width, view.height);
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

export function decode(frame, buffer) {
  const { width, height, fields } = frame;
  const length = width * height;
  if (width < 2 || height < 2 || buffer.byteLength !== fields.length * length * 4) throw Error('Invalid grid size');
  const grid = { width, height };
  fields.forEach((field, i) => {
    const values = new Float32Array(buffer, i * length * 4, length);
    if (values.some(Number.isFinite)) grid[field] = values;
  });
  return grid;
}

function projection(grid, view) {
  const [west, south, east, north] = bounds;
  const dx = (view.x(east) - view.x(west)) / (grid.width - 1);
  const dLat = (north - south) / (grid.height - 1);
  const left = view.x(west);
  return {
    dx,
    x: (i) => left + i * dx,
    y: (j) => view.y(north - j * dLat),
    col: (x) => (x - left) / dx,
    row: (y) => (north - view.lat(y)) / dLat,
  };
}

// Keep each source cell's value, with no smoothing across gaps. Zero is clear,
// sub-threshold positives are the palest band, missing cells are gray.
const rasters = new WeakMap();
function raster(values, width, height) {
  if (rasters.has(values)) return rasters.get(values);
  const { colors, breaks } = forecastScale;
  const cells = document.createElement('canvas');
  cells.width = width;
  cells.height = height;
  const buffer = cells.getContext('2d');
  const image = buffer.createImageData(width, height);
  const palette = colors.map((color) => Number.parseInt(color.slice(1), 16));
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (value === 0) continue;
    const missing = !Number.isFinite(value) || value < 0;
    let band = 0;
    while (value >= breaks[band]) band++;
    const rgb = missing ? 0x76767d : palette[band];
    const offset = 4 * i;
    image.data[offset] = rgb >> 16;
    image.data[offset + 1] = (rgb >> 8) & 255;
    image.data[offset + 2] = rgb & 255;
    image.data[offset + 3] = missing ? 215 : 192;
  }
  buffer.putImageData(image, 0, 0);
  rasters.set(values, cells);
  return cells;
}

export function paintAmounts(ctx, view, grid, field) {
  const { width, height } = grid;
  const cells = raster(grid[field], width, height);
  const { x, y, dx, row } = projection(grid, view);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x(0), y(0), dx * (width - 1), y(height - 1) - y(0));
  ctx.clip();
  for (let j = Math.max(0, Math.round(row(0))); j < height; j++) {
    const top = Math.round(y(j - 0.5));
    if (top > view.height) break;
    const bottom = Math.round(y(j + 0.5));
    if (bottom > top) ctx.drawImage(cells, 0, j, width, 1, x(-0.5), top, width * dx, bottom - top);
  }
  ctx.restore();
}

function label(ctx, text, x, y, color) {
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#071e32e6';
  ctx.fillStyle = color;
  ctx.strokeText(text, x, y);
  ctx.fillText(text, x, y);
}

// Connect equal-temperature crossings of grid edges. Do not draw an
// isotherm through a cell with any missing corners.
export function paintIsotherms(ctx, view, grid, field, free) {
  const { width, height } = grid;
  const { x, y, dx, col, row } = projection(grid, view);
  const values = grid[field];
  const paths = new Map();
  const lastCol = Math.min(width - 1, Math.ceil(col(view.width)));
  const lastRow = Math.min(height - 1, Math.ceil(row(view.height)));
  const firstCol = Math.max(0, Math.floor(col(0)));
  for (let j = Math.max(0, Math.floor(row(0))); j < lastRow; j++) {
    const top = y(j);
    const bottom = y(j + 1);
    for (let i = firstCol; i < lastCol; i++) {
      const index = j * width + i;
      const a = values[index],
        b = values[index + 1],
        c = values[index + width + 1],
        d = values[index + width];
      const min = Math.min(a, b, c, d),
        max = Math.max(a, b, c, d);
      if (!Number.isFinite(min) || !Number.isFinite(max)) continue;
      for (let t = Math.floor(min / 6) * 6 + 6; t <= max; t += 6) {
        const left = x(i);
        const hits = [];
        if (a < t !== b < t) hits.push([left + (dx * (t - a)) / (b - a), top]);
        if (b < t !== c < t) hits.push([left + dx, top + ((bottom - top) * (t - b)) / (c - b)]);
        if (c < t !== d < t) hits.push([left + (dx * (t - d)) / (c - d), bottom]);
        if (d < t !== a < t) hits.push([left, top + ((bottom - top) * (t - a)) / (d - a)]);
        if (!paths.has(t)) paths.set(t, { line: new Path2D(), labels: [] });
        const { line, labels } = paths.get(t);
        if (hits.length === 4 && a < t === (a + b + c + d) / 4 < t) hits.push(hits.shift());
        for (let k = 0; k < hits.length; k += 2) {
          const [px, py] = hits[k];
          line.moveTo(px, py);
          line.lineTo(...hits[k + 1]);
          if (labels.every(([lx, ly]) => Math.hypot(px - lx, py - ly) > 170) && free(px, py, 17)) labels.push([px, py]);
        }
      }
    }
  }
  ctx.save();
  ctx.font = 'bold 11px system-ui,sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  for (const [t, { line, labels }] of paths) {
    const color = t < 0 ? '#98ecff' : '#ffbd80';
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = '#092336b3';
    ctx.stroke(line);
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = color;
    ctx.stroke(line);
    for (const [px, py] of labels) label(ctx, t + '°', px, py, color);
  }
  // On a close-up the visible area can fall entirely between two contours.
  // Label actual grid nodes, not a temperature interpolated at the camera.
  if (![...paths.values()].some(({ labels }) => labels.length)) {
    for (let py = 70; py < view.height; py += 160) {
      for (let px = 68; px < view.width; px += 170) {
        const i = Math.round(col(px)),
          j = Math.round(row(py));
        if (i < 0 || i >= width || j < 0 || j >= height) continue;
        const temp = values[j * width + i];
        if (Number.isFinite(temp) && free(x(i), y(j), 20))
          label(ctx, temp.toFixed(1) + '°', x(i), y(j), temp < 0 ? '#98ecff' : '#ffbd80');
      }
    }
  }
  ctx.restore();
}

// Reserve space for the map controls and other labels in screen coordinates.
export function placeLabels(view, caption, legend) {
  const used = [];
  const right = caption.offsetLeft + caption.offsetWidth + 6;
  const bottom = caption.offsetTop + caption.offsetHeight + 8;
  const keyRight = legend.offsetLeft + legend.offsetWidth + 6;
  const keyTop = legend.offsetTop - 8;
  return (x, y, half) => {
    if (x < half || y < 12 || x > view.width - half || y > view.height - 16) return false;
    if (
      (x - half < right && y < bottom) ||
      (x + half > view.width - 54 && y < 94) ||
      (x - half < keyRight && y > keyTop)
    )
      return false;
    if (used.some(([lx, ly, w]) => Math.abs(x - lx) < w + half + 23 && Math.abs(y - ly) < 46)) return false;
    used.push([x, y, half]);
    return true;
  };
}

export function paintNames(ctx, view, stations, english, free) {
  ctx.save();
  ctx.font = '600 12px system-ui,sans-serif';
  ctx.lineJoin = 'round';
  ctx.textAlign = 'center';
  for (const [ja, en, lon, lat] of stations) {
    const x = view.x(lon),
      y = view.y(lat);
    if (x < 0 || y < 8 || x > view.width || y > view.height) continue;
    const text = english ? en : ja;
    const half = ctx.measureText(text).width / 2 + 7;
    if (!free(x, y + 10, half)) continue;
    ctx.beginPath();
    ctx.arc(x, y, 2.4, 0, 2 * Math.PI);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.strokeStyle = '#0c2742';
    ctx.lineWidth = 1;
    ctx.stroke();
    label(ctx, text, x, y + 16, '#fff');
  }
  ctx.restore();
}

// Meteorological U is eastward, V northward. Screen Y grows southward.
// Sample vectors for particle advection only, never to fill missing data.
export function windField(ctx, view, grid, animate, particles) {
  const { width, height, u, v } = grid;
  if (!u || !v) return;
  const { col, row } = projection(grid, view);
  const sample = (array, i, fx, fy) =>
    (1 - fy) * ((1 - fx) * array[i] + fx * array[i + 1]) +
    fy * ((1 - fx) * array[i + width] + fx * array[i + width + 1]);
  function segment(x, y, scale) {
    const gx = col(x),
      gy = row(y);
    const i = Math.floor(gx),
      j = Math.floor(gy);
    if (i < 0 || i >= width - 1 || j < 0 || j >= height - 1) return;
    const index = i + j * width;
    const dx = sample(u, index, gx - i, gy - j);
    const dy = -sample(v, index, gx - i, gy - j);
    const speed = Math.hypot(dx, dy);
    if (!Number.isFinite(speed) || speed < 0.1) return;
    const length = scale * Math.min(35, speed);
    const endX = x + (dx / speed) * length;
    const endY = y + (dy / speed) * length;
    ctx.moveTo(x, y);
    ctx.lineTo(endX, endY);
    if (!animate) {
      const angle = Math.atan2(dy, dx);
      const size = Math.min(5, length * 0.5);
      for (const offset of [-0.55, 0.55]) {
        ctx.moveTo(endX, endY);
        ctx.lineTo(endX - size * Math.cos(angle + offset), endY - size * Math.sin(angle + offset));
      }
    }
    return [endX, endY];
  }
  function stroke() {
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#06233955';
    ctx.lineWidth = 2.4;
    ctx.globalCompositeOperation = 'destination-over';
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = '#ffffffdf';
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }
  if (!animate) {
    ctx.beginPath();
    for (let y = 24; y < view.height; y += 42) for (let x = 24; x < view.width; x += 42) segment(x, y, 1.6);
    stroke();
    return;
  }
  const spawn = () => [Math.random() * view.width, Math.random() * view.height];
  const count = Math.min(1500, Math.ceil((view.width * view.height) / 515));
  while (particles.length < count) particles.push(spawn());
  particles.length = count;
  let last = 0;
  return (time) => {
    if (time - last < 40) return;
    const dt = Math.min(time - last, 80) / 240;
    last = time;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,0.11)';
    ctx.fillRect(0, 0, view.width, view.height);
    ctx.globalCompositeOperation = 'source-over';
    ctx.beginPath();
    for (let i = 0; i < particles.length; i++) {
      const [x, y] = particles[i];
      const out = x < 0 || x >= view.width || y < 0 || y >= view.height;
      particles[i] = (out || Math.random() < 0.023 ? undefined : segment(x, y, dt)) ?? spawn();
    }
    stroke();
  };
}
