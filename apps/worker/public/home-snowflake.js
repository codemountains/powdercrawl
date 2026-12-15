// Project six branching arms onto a grid of upright characters. Even edge-on, the
// branches keep their thickness and the characters keep their shape.
const canvas = document.querySelector('#sample-note canvas');
const context = canvas.getContext('2d');
const columns = 81;
const rows = 45;
const aspect = columns / rows;
const centerX = (columns - 1) / 2;
const centerY = (rows - 1) / 2;
const shades = ' .:;!i+~=txow8B@@';
const grid = new Uint8Array(columns * rows);

// Each branch is a line with round ends. Shade its cells by distance to the
// centerline in character widths, accounting for cells being taller than wide.
function branch(x, y, endX, endY, radius, light) {
  const dx = endX - x;
  const dy = endY - y;
  const lengthSquared = dx * dx + dy * dy;
  const top = Math.ceil((Math.min(y, endY) - radius) / aspect);
  const left = Math.ceil(Math.min(x, endX) - radius);
  for (let row = top; row <= (Math.max(y, endY) + radius) / aspect; row++) {
    for (let col = left; col <= Math.max(x, endX) + radius; col++) {
      const u = col - x;
      const v = row * aspect - y;
      const t = Math.max(0, Math.min(1, (u * dx + v * dy) / lengthSquared));
      const distance = Math.hypot(u - t * dx, v - t * dy) / radius;
      if (distance >= 1) continue;
      const shade = Math.round((shades.length - 1) * light * Math.sqrt(1 - distance * distance));
      const index = (row + centerY) * columns + col + centerX;
      grid[index] = Math.max(grid[index], shade);
    }
  }
}

// Distance along an arm and length of the two twigs branching off at 60 degrees.
const forks = [
  [6, 6],
  [18, 10],
  [25, 7.5],
  [31, 4.5],
];

function draw(turn) {
  grid.fill(0);
  const yaw = Math.cos(turn);
  for (let i = 0; i < 6; i++) {
    // The crystal also rolls 30 degrees with each half-turn.
    const angle = (i * Math.PI) / 3 - turn / 6;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const light = 0.94 + 0.06 * c * Math.sin(turn);
    branch(0, 0, 37 * c * yaw, 37 * s, 2, light);
    for (const side of [-1, 1]) {
      for (const [base, length] of forks) {
        const x = base + length / 2;
        const y = side * length * Math.sin(Math.PI / 3);
        branch(base * c * yaw, base * s, (x * c - y * s) * yaw, x * s + y * c, 1.55, light);
      }
    }
  }
  context.clearRect(0, 0, canvas.width, canvas.height);
  for (let row = 0; row < rows; row++) {
    let line = '';
    for (let col = 0; col < columns; col++) line += shades[grid[row * columns + col]];
    context.fillText(line, canvas.width / 2, ((row + 0.5) * canvas.height) / rows, canvas.width);
  }
}

if (context) {
  context.font = 'bold 17px Menlo, Consolas, monospace';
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
    interval = setInterval(() => draw(((performance.now() - start) * Math.PI) / 2700), 1000 / 24);
  }
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  }).observe(canvas);
  reducedMotion.addEventListener('change', update);
  document.addEventListener('visibilitychange', update);
  window.addEventListener('themechange', update);
}
