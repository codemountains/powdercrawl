// Draw the logo in the 64 × 64 coordinate system of powdercrawl-icon.svg.
// The arms sway while the characters stay upright.
const canvas = document.querySelector('.home-snowflake canvas');
const context = canvas.getContext('2d');
const columns = 55;
const rows = 31;
const cellWidth = 64 / columns;
const cellHeight = 64 / rows;
const shades = ' .:;!i+~=txow8B@@';
const grid = new Uint8Array(columns * rows);

// Shade each cell by its distance to a round-ended stroke. A single point draws a grain.
function stroke([x, y], [endX, endY], radius = 2.7, light = 1) {
  const dx = endX - x;
  const dy = endY - y;
  const lengthSquared = dx * dx + dy * dy;
  const top = Math.floor((Math.min(y, endY) - radius) / cellHeight);
  const left = Math.floor((Math.min(x, endX) - radius) / cellWidth);
  for (let row = top; row <= (Math.max(y, endY) + radius) / cellHeight; row++) {
    for (let col = left; col <= (Math.max(x, endX) + radius) / cellWidth; col++) {
      const u = (col + 0.5) * cellWidth - x;
      const v = (row + 0.5) * cellHeight - y;
      const t = lengthSquared ? Math.max(0, Math.min(1, (u * dx + v * dy) / lengthSquared)) : 0;
      const distance = Math.hypot(u - t * dx, v - t * dy) / radius;
      if (distance >= 1) continue;
      const shade = Math.round((shades.length - 1) * light * Math.sqrt(1 - distance * distance));
      const index = row * columns + col;
      grid[index] = Math.max(grid[index], shade);
    }
  }
}

function grain(x, y, radius, phase) {
  const lift = (1 - Math.cos(phase)) / 2;
  const center = [x + 3 * lift, y - 4 * lift];
  stroke(center, center, radius, 1 - 0.38 * lift);
}

function draw(phase) {
  grid.fill(0);
  const sway = Math.sin(phase);
  const center = [29 + sway, 36 - 1.4 * sway];
  for (let i = 0; i < 6; i++) {
    const angle = (i * Math.PI) / 3 + 0.09 * sway;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const point = (x, y) => [center[0] + x * c - y * s, center[1] + x * s + y * c];
    stroke(center, point(0, -21.8));
    for (const side of [-1, 1]) stroke(point(0, -13.7), point(side * 6.5, -18.2));
  }
  grain(49, 12, 4.2, phase);
  grain(54.5, 20.5, 2.3, phase - 0.5);

  context.clearRect(0, 0, canvas.width, canvas.height);
  for (let row = 0; row < rows; row++) {
    let line = '';
    for (let col = 0; col < columns; col++) line += shades[grid[row * columns + col]];
    context.fillText(line, canvas.width / 2, ((row + 0.5) * canvas.height) / rows, canvas.width);
  }
}

if (context) {
  context.font = 'bold 25px Menlo, Consolas, monospace';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let visible = false;
  let interval;
  function update() {
    clearInterval(interval);
    if (!visible || document.hidden) return;
    context.fillStyle = getComputedStyle(canvas).color;
    draw(0);
    if (reducedMotion.matches) return;
    const start = performance.now();
    interval = setInterval(() => draw(((performance.now() - start) * 2 * Math.PI) / 5000), 1000 / 24);
  }
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  }).observe(canvas);
  reducedMotion.addEventListener('change', update);
  document.addEventListener('visibilitychange', update);
  window.addEventListener('themechange', update);
}
