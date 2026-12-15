// Snow falling on a mountain range of stacked contour layers, behind the home hero. The scene draws everything with
// a few shaders of its own, so it uses WebGL 2 directly. The canvas is decoration only: without JavaScript or
// WebGL 2 the hero keeps its sky, and with reduced motion it shows one still frame.

const container = document.querySelector('.hero-scene');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
// The label and the colored words of the headline need the land behind them to stay close to the sky color.
const lightText = ['.hero-label', '.headline-line em'].flatMap((selector) => document.querySelector(selector) ?? []);

// The eye looks down on the ranges at an angle, as at a relief model on a table.
const eye = { y: 132, z: 40 };
const lookDown = Math.tan((13 * Math.PI) / 180); // Tangent of the angle between the view and the horizontal.
const designTan = Math.tan((30 * Math.PI) / 360); // Tangent of half the vertical field of view on a wide screen.
const terrain = { near: 50, far: 980, columns: 360, rows: 260 };
// The far plane lies beyond the far edge of the land, so the shader fades that edge out instead of the plane
// cutting it off.
const clip = { near: 1, far: terrain.far + eye.y };
// The mountains are drawn as stacked contour layers, like a cut-paper relief map: above the valley floor, a layer
// starts every 2.5 units of height.
const contours = { base: 0.5, step: 2.5 };
const flakes = { near: 12, far: 170, max: 900 };
const sky = [0.925, 0.929, 0.933]; // #ecedee, the hero sky that distant ridges fade into.
const sun = [-0.72, 0.75, 0.42].map((value, _, all) => value / Math.hypot(...all));

// GLSL needs a decimal point in every float.
const glsl = (value) => value.toFixed(6);
const vec3 = (values) => `vec3(${values.map(glsl).join(', ')})`;
// Every shader starts with this. GLSL ES 3.00 must be declared on the first line.
const header = '#version 300 es\nprecision highp float;\n';
// Moves a point of the world into the view of the eye, which is tilted down by lookDown, and from there into clip
// space.
const pitch = Math.atan(lookDown);
// 1 behind the accent text on the hero, falling to 0 over soft canvas pixels around it.
const lightTextShader = `
  uniform float night;
  uniform vec4 copy; // Center and half size of the light text, in canvas pixels from the bottom left.
  uniform float soft;
  float behindText() {
    vec2 outside = max(abs(gl_FragCoord.xy - copy.xy) - copy.zw, 0.0);
    return 1.0 - smoothstep(0.0, soft, length(outside));
  }
`;
const camera = `
  uniform vec2 view; // Half the width and height of the view, one unit in front of the eye.
  vec3 fromEye(vec3 world) {
    vec3 p = world - vec3(0.0, ${glsl(eye.y)}, ${glsl(eye.z)});
    return vec3(p.x, ${glsl(Math.cos(pitch))} * p.y - ${glsl(Math.sin(pitch))} * p.z,
      ${glsl(Math.sin(pitch))} * p.y + ${glsl(Math.cos(pitch))} * p.z);
  }
  vec4 project(vec3 seen) {
    float depth = (seen.z * ${glsl(clip.far + clip.near)} + ${glsl(2 * clip.far * clip.near)}) / ${glsl(clip.near - clip.far)};
    return vec4(seen.xy / view, depth, -seen.z);
  }
`;

function smoothstep(edge0, edge1, x) {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
}

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 2D simplex noise with a fixed seed, so every visit shows the same range.
function simplex(seed) {
  const next = random(seed);
  const source = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [source[i], source[j]] = [source[j], source[i]];
  }
  const perm = new Uint8Array(512).map((_, i) => source[i & 255]);
  const gx = [1, -1, 1, -1, 1, -1, 0, 0];
  const gy = [1, 1, -1, -1, 0, 0, 1, -1];
  const f2 = 0.5 * (Math.sqrt(3) - 1);
  const g2 = (3 - Math.sqrt(3)) / 6;
  const corner = (hash, x, y) => {
    const t = 0.5 - x * x - y * y;
    if (t <= 0) return 0;
    const g = hash & 7;
    return t * t * t * t * (gx[g] * x + gy[g] * y);
  };
  return (x, y) => {
    const s = (x + y) * f2;
    const i = Math.floor(x + s);
    const j = Math.floor(y + s);
    const t = (i + j) * g2;
    const x0 = x - i + t;
    const y0 = y - j + t;
    const i1 = x0 > y0 ? 1 : 0;
    const j1 = 1 - i1;
    const ii = i & 255;
    const jj = j & 255;
    return (
      70 *
      (corner(perm[ii + perm[jj]], x0, y0) +
        corner(perm[ii + i1 + perm[jj + j1]], x0 - i1 + g2, y0 - j1 + g2) +
        corner(perm[ii + 1 + perm[jj + 1]], x0 - 1 + 2 * g2, y0 - 1 + 2 * g2))
    );
  };
}

// Ridged noise: sharp creases like gullies, in about 0 to 1.
function ridged(noise, x, y) {
  let sum = 0;
  let amplitude = 0.5;
  let frequency = 1;
  for (let octave = 0; octave < 3; octave++) {
    const n = 1 - Math.abs(noise(x * frequency, y * frequency));
    sum += n * n * amplitude;
    frequency *= 2.1;
    amplitude *= 0.5;
  }
  return sum / 0.875;
}

// Peaks in three ranges, from the far haze to the foothills. Each range is low behind the hero copy and rises
// toward the sides of the view.
function placePeaks(next) {
  const ranges = [
    { distance: 780, spacing: 158, height: 120, middle: 0.4 },
    { distance: 580, spacing: 124, height: 90, middle: 0.15 },
    { distance: 440, spacing: 113, height: 55, middle: 0 },
  ];
  const peaks = [];
  for (const range of ranges) {
    const halfWidth = range.distance * 0.85 + 20;
    for (let x = -halfWidth; x < halfWidth; x += range.spacing * (0.7 + 0.6 * next())) {
      const distance = range.distance + (next() - 0.5) * range.spacing * 1.5;
      const side = Math.abs(x / (distance * designTan * 2.2));
      const lift = range.middle + (1 - range.middle) * smoothstep(0.12, 0.95, side);
      const height = range.height * lift * (0.65 + 0.5 * next());
      if (height < 8) continue;
      const radius = height * (1.3 + 0.9 * next());
      peaks.push({
        x,
        z: eye.z - distance,
        height,
        radius,
        // Ridges reach up to 1.6 radii from the summit, in three to five directions.
        reach: radius * 1.6,
        arms: 3 + Math.floor(next() * 3),
        turn: next() * Math.PI * 2,
      });
    }
  }
  return peaks;
}

// Returns the heights along one row of the mesh. Warping moves a sample by up to 16 units, so a row needs only the
// peaks within that margin of their reach.
function createRowHeight(noise) {
  const peaks = placePeaks(random(5));
  return (z) => {
    const nearby = peaks.filter((peak) => Math.abs(z - peak.z) < peak.reach + 16);
    return (x) => {
      // Warping bends the faces and ridges, so no peak is a perfect pyramid.
      const wx = x + noise(x * 0.011, z * 0.011) * 16;
      const wz = z + noise(x * 0.011 + 31, z * 0.011) * 16;
      let height = 0;
      for (const peak of nearby) {
        const dx = wx - peak.x;
        const dz = wz - peak.z;
        const squared = dx * dx + dz * dz;
        if (squared >= peak.reach * peak.reach) continue;
        const arm = Math.cos(((Math.atan2(dz, dx) - peak.turn) * peak.arms) / 2) ** 2;
        const t = 1 - Math.sqrt(squared) / (peak.radius * (1 + 0.6 * arm * arm * arm));
        if (t > 0) height = Math.max(height, peak.height * t ** 1.6);
      }
      // Gullies cut the faces, more deeply higher up, and a rolling snowfield fills the valley floor.
      height += (ridged(noise, x * 0.02, z * 0.02) - 0.5) * 5 * smoothstep(6, 60, height);
      return height + (noise(x * 0.015 + 40, z * 0.015) * 0.5 + 0.5) * 7 - 4;
    };
  };
}

const pause = () => new Promise((resolve) => setTimeout(resolve));

// Adds a triangle's normal, scaled by its area, to each of its corners, so each corner ends up with the average of
// the faces around it, weighted by their size.
function addFace(positions, normals, a, b, c) {
  const from = (corner, axis) => positions[corner * 3 + axis] - positions[b * 3 + axis];
  const [ux, uy, uz] = [from(c, 0), from(c, 1), from(c, 2)];
  const [vx, vy, vz] = [from(a, 0), from(a, 1), from(a, 2)];
  const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  for (const corner of [a, b, c]) {
    for (let axis = 0; axis < 3; axis++) normals[corner * 3 + axis] += normal[axis];
  }
}

// A height field that spreads out with distance, so its columns stay evenly spaced on screen. It is built a few
// rows at a time, so the page stays responsive on slow phones.
async function createTerrain() {
  const noise = simplex(11);
  const rowHeight = createRowHeight(noise);
  const { near, far, columns, rows } = terrain;
  const stride = columns + 1;
  const positions = new Float32Array(stride * (rows + 1) * 3);
  const normals = new Float32Array(positions.length);
  const indices = new Uint32Array(columns * rows * 6);
  for (let row = 0; row <= rows; row++) {
    if (row % 16 === 15) await pause();
    const distance = near + (far - near) * (row / rows) ** 1.25;
    const z = eye.z - distance;
    const heightAt = rowHeight(z);
    for (let column = 0; column <= columns; column++) {
      const x = ((column / columns) * 2 - 1) * (distance * 0.85 + 20);
      positions.set([x, heightAt(x), z], (row * stride + column) * 3);
    }
    // With this row in place, the strip of triangles between it and the row in front is complete.
    for (let column = 0; row > 0 && column < columns; column++) {
      const a = (row - 1) * stride + column;
      const b = a + stride;
      indices.set([a, a + 1, b, b, a + 1, b + 1], ((row - 1) * columns + column) * 6);
      addFace(positions, normals, a, a + 1, b);
      addFace(positions, normals, b, a + 1, b + 1);
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.sqrt(normals[i] ** 2 + normals[i + 1] ** 2 + normals[i + 2] ** 2) || 1;
    for (let axis = 0; axis < 3; axis++) normals[i + axis] /= length;
  }

  return {
    attributes: { position: [positions, 3], normal: [normals, 3] },
    indices,
    vertex: `${camera}
      in vec3 position;
      in vec3 normal;
      out vec3 vNormal;
      out float vLevel;
      out float vDistance;
      out float vHeight;
      out float vSide;
      void main() {
        vec3 seen = fromEye(position);
        vNormal = normal;
        vLevel = (position.y - ${glsl(contours.base)}) / ${glsl(contours.step)};
        vDistance = -seen.z;
        vHeight = position.y;
        vSide = position.x / vDistance;
        gl_Position = project(seen);
      }`,
    fragment: `${lightTextShader}
      uniform float pixels;
      uniform float canvasHeight;
      in vec3 vNormal;
      in float vLevel;
      in float vDistance;
      in float vHeight;
      in float vSide;
      out vec4 fragColor;
      // Cel shading: flat tones split by crisp, antialiased edges.
      vec3 tone(vec3 normal) {
        float light = max(dot(normal, ${vec3(sun)}), 0.0);
        float edge = fwidth(light) * 0.75 + 0.002;
        float lit = smoothstep(0.34 - edge, 0.34 + edge, light);
        float shade = smoothstep(0.16 - edge, 0.16 + edge, light);
        if (night > 0.5) return mix(mix(vec3(0.04, 0.08, 0.12), vec3(0.10, 0.18, 0.25), shade), vec3(0.20, 0.32, 0.42), lit);
        return mix(mix(vec3(0.85, 0.86, 0.88), vec3(0.91, 0.92, 0.93), shade), vec3(0.98), lit);
      }
      void main() {
        vec3 normal = normalize(vNormal);
        // The surface stays smooth, and each layer is painted on it: a flat top, then the layer's vertical edge just
        // below the next contour. The edge takes as much of the band between two contours as a wall one layer high
        // would cover on screen, so faces seen head-on are mostly edges and slopes seen from above mostly tops.
        // Gentle slopes, such as the foot of a range seen edge-on near the horizon, keep their tops only.
        float spread = fwidth(vLevel);
        float layer = fract(vLevel);
        float wall = min(${glsl(contours.step)} * pixels / vDistance * spread, 0.85);
        vec3 outward = vec3(normal.x, 0.0, normal.z);
        float steep = smoothstep(0.1, 0.3, length(outward));
        float side = smoothstep(1.0 - wall - spread, 1.0 - wall, layer) * step(0.0, vLevel) * steep;
        vec3 edgeNormal = steep > 0.0 ? normalize(outward) : normal;
        vec3 color = vLevel < 0.0 ? tone(normal) : mix(tone(vec3(0.0, 1.0, 0.0)), tone(edgeNormal), side);
        // A hairline along the top of each edge, stronger every fourth layer. Where the lines would crowd closer than
        // a few pixels, they fade out instead of flickering.
        float offset = abs(fract(vLevel + 0.5) - 0.5);
        float contour = (1.0 - smoothstep(0.2 * spread, 0.9 * spread, offset)) * step(-0.5, vLevel)
          * (1.0 - smoothstep(0.18, 0.4, spread));
        // Toward the bottom of the hero, the rolling valley floor would fill the space behind the description and the
        // connect button with loops, so the lines fade there.
        contour *= 1.0 - 0.8 * (1.0 - smoothstep(0.15, 0.55, gl_FragCoord.y / canvasHeight));
        float major = step(abs(mod(vLevel + 0.5, 4.0) - 0.5), 0.5);
        vec3 line = night > 0.5 ? vec3(0.44, 0.66, 0.80) : vec3(0.42, 0.43, 0.45);
        color = mix(color, line, contour * mix(0.2, 0.38, major));
        // Moonlight reaches the ridges. The valley floor fades toward the page background (#10171d).
        if (night > 0.5) color = mix(vec3(0.063, 0.090, 0.114), color, 0.22 + 0.78 * smoothstep(0.0, 55.0, vHeight));
        // Mist settles in the valleys, and distance fades the ridges into the sky. The sun is on the left, so the
        // slopes seen on the left face away from it; a light wash keeps them as pale as the sunlit right.
        float mist = (1.0 - smoothstep(0.0, 30.0, vHeight)) * 0.5 * smoothstep(410.0, 660.0, vDistance);
        float haze = smoothstep(300.0, ${glsl(terrain.far * 0.9)}, vDistance);
        float wash = smoothstep(0.05, 0.4, -vSide) * 0.4;
        // Clear the land behind the accent text so it keeps its contrast in either sky.
        float clearing = behindText() * 0.85;
        vec3 skyColor = night > 0.5 ? vec3(0.098, 0.169, 0.227) : ${vec3(sky)};
        color = mix(color, skyColor, max(max(mist, haze), max(wash, clearing)));
        // The far edge of the field fades out, so the hero sky shows through where the land ends.
        float edge = smoothstep(${glsl(terrain.far * 0.7)}, ${glsl(terrain.far * 0.95)}, vDistance);
        fragColor = vec4(color, 1.0 - edge);
      }`,
  };
}

// Flakes live in the eye's space: each one keeps a depth and wraps around the view, so the screen stays evenly
// covered. Nearer flakes are larger and fall faster across the screen; the farthest fade into the haze. They are
// drawn over the still image of the land, so a flake never hides behind a slope; those that could are too faint to
// tell.
function createSnowfall() {
  const next = random(29);
  const positions = new Float32Array(flakes.max * 3);
  const seeds = new Float32Array(flakes.max);
  for (let i = 0; i < flakes.max; i++) {
    positions.set([next(), next(), next()], i * 3);
    seeds[i] = next();
  }
  return {
    attributes: { position: [positions, 3], seed: [seeds, 1] },
    vertex: `${camera}
      in vec3 position;
      in float seed;
      uniform float time;
      uniform float pixels;
      out float vAlpha;
      out float vNear;
      void main() {
        float depth = mix(${glsl(flakes.near)}, ${glsl(flakes.far)}, position.z * position.z);
        vec2 extent = view * depth * 2.3;
        float speed = 1.1 + 0.9 * fract(seed * 7.13);
        float y = (fract(position.y - time * speed / extent.y) - 0.5) * extent.y;
        float sway = sin(time * (0.5 + 0.7 * seed) + seed * 40.0) * (0.12 + 0.3 * fract(seed * 3.7));
        float x = (fract(position.x + time * 0.4 / extent.x) - 0.5) * extent.x + sway;
        gl_Position = project(vec3(x, y, -depth));
        float radius = mix(0.035, 0.07, fract(seed * 11.3));
        gl_PointSize = clamp(2.0 * radius * pixels / depth, 1.0, 40.0);
        vAlpha = 1.0 - smoothstep(${glsl(flakes.far * 0.45)}, ${glsl(flakes.far)}, depth);
        vNear = 1.0 - smoothstep(7.0, 60.0, depth);
      }`,
    fragment: `${lightTextShader}
      in float vAlpha;
      in float vNear;
      out vec4 fragColor;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        // Near flakes are out of focus, with softer edges and darker centers.
        float disc = (1.0 - smoothstep(mix(0.45, 0.2, vNear), 1.0, r)) * vAlpha * mix(0.6, 0.35, vNear);
        disc *= (1.0 - 0.8 * behindText()) * mix(1.0, 0.5, night);
        if (disc <= 0.0) discard;
        // Use a cool blue-grey against the pale daytime sky and silver against the night sky.
        vec3 color = night > 0.5
          ? mix(vec3(0.84, 0.85, 0.86), vec3(0.76, 0.77, 0.78), vNear)
          : mix(vec3(0.65, 0.73, 0.78), vec3(0.54, 0.64, 0.71), vNear);
        fragColor = vec4(color, disc);
      }`,
  };
}

// A few large, out-of-focus flakes drift just in front of the lens near both sides, fading behind the lightest text,
// and shrink on narrow screens. Positions are in clip space; each disc has a lighter rim, like anime bokeh.
function createBokeh() {
  const next = random(41);
  const count = 9;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) positions.set([(i + next() * 0.8) / count, next(), next()], i * 3);
  return {
    count,
    attributes: { position: [positions, 3] },
    vertex: `
      in vec3 position;
      uniform float time;
      uniform float ratio;
      uniform float aspect;
      void main() {
        float side = position.x < 0.5 ? -1.0 : 1.0;
        float x = side * mix(0.42, 1.08, fract(position.x * 2.0)) + sin(time * 0.3 + position.z * 20.0) * 0.04;
        float y = 1.3 - fract(position.y + time * (0.015 + 0.025 * position.z)) * 2.6;
        gl_Position = vec4(x, y, 0.0, 1.0);
        gl_PointSize = mix(34.0, 86.0, position.z) * ratio * clamp(aspect / 2.0, 0.55, 1.0);
      }`,
    fragment: `${lightTextShader}
      out vec4 fragColor;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float body = (1.0 - smoothstep(0.86, 1.0, r)) * (1.0 - 0.8 * behindText());
        if (body <= 0.0) discard;
        // Keep the rim light while giving the center enough contrast against the overcast sky.
        vec3 center = night > 0.5 ? vec3(0.8, 0.81, 0.83) : vec3(0.54, 0.64, 0.71);
        vec3 color = mix(center, vec3(0.97), smoothstep(0.6, 0.92, r));
        fragColor = vec4(color, body * (night > 0.5 ? 0.04 : 0.16));
      }`,
  };
}

// Compiles a layer's shaders and uploads its data. Returns a function that makes the layer current and sets its
// uniforms: a number becomes a float, an array a vector.
function upload(gl, { vertex, fragment, attributes, indices }) {
  const program = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ].map(([type, source]) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, header + source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(shaders.map((shader) => gl.getShaderInfoLog(shader)).join('') || gl.getProgramInfoLog(program));
  }
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  for (const [name, [data, size]] of Object.entries(attributes)) {
    const location = gl.getAttribLocation(program, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
  }
  if (indices) {
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  }
  gl.bindVertexArray(null);
  const locations = new Map();
  return (uniforms) => {
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    for (const [name, value] of Object.entries(uniforms)) {
      if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name));
      const vector = [value].flat();
      gl[`uniform${vector.length}fv`](locations.get(name), vector);
    }
  };
}

async function start() {
  if (!container || matchMedia('(forced-colors: active)').matches) return;
  const canvas = document.createElement('canvas');
  // The land is antialiased once, when it is drawn, so the canvas itself needs no antialiasing.
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, powerPreference: 'low-power' });
  if (!gl) return; // No WebGL 2: the hero keeps its plain sky.
  container.append(canvas);

  // The GPU side: the layers, and the image of the land that every frame starts from.
  let use;
  let land;
  let drawnFor = ''; // The size and light text the image of the land was drawn for.
  let frame = 0;
  let pending = 0; // A redraw of the land that waits for the size to settle.

  // A lost context leaves the hero with its sky until the browser restores it. The listeners go on before the land
  // is built, as a context lost meanwhile is only restored if its loss is handled.
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault(); // Asks the browser to restore the context.
    cancelAnimationFrame(frame);
    frame = 0;
    clearTimeout(pending);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (!use) return; // The first prepare(), once the land is built, uploads to the restored context.
    prepare();
    refresh();
    update();
  });

  const layers = { land: await createTerrain(), snow: createSnowfall(), bokeh: createBokeh() };
  const theme = document.documentElement.dataset.theme;
  let night = Number(theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches);

  // The view, set on every resize.
  let ratio = 1;
  let aspect = 1;
  let view = [1, 1]; // Half the width and height of the view, one unit in front of the eye.
  let pixels = 1; // Canvas pixels per unit of height, one unit in front of the eye.
  let copy = [0, 0, 0, 0]; // Center and half size of the light text, in canvas pixels from the bottom left.
  let soft = 1;
  let flakeCount = 0;

  function prepare() {
    use = Object.fromEntries(Object.entries(layers).map(([name, layer]) => [name, upload(gl, layer)]));
    land = { framebuffer: gl.createFramebuffer(), image: gl.createRenderbuffer(), width: 0, height: 0 };
    drawnFor = '';
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    // Straight alpha in, premultiplied alpha out, as the page composites the canvas.
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  // Draws the land with 4× multisampling, then resolves it into the image. Only changes to the layout or theme
  // draw it again; the multisampled buffers are freed right away.
  function drawLand() {
    const { width, height } = canvas;
    const sampled = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, sampled);
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
    const buffers = [
      [gl.RGBA8, gl.COLOR_ATTACHMENT0],
      [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT],
    ].map(([format, attachment]) => {
      const buffer = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer);
      return buffer;
    });
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    use.land({ view, pixels, copy, soft, night, canvasHeight: height });
    gl.drawElements(gl.TRIANGLES, layers.land.indices.length, gl.UNSIGNED_INT, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    gl.bindRenderbuffer(gl.RENDERBUFFER, land.image);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, width, height);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, land.framebuffer);
    gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, land.image);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, sampled);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(sampled);
    for (const buffer of buffers) gl.deleteRenderbuffer(buffer);
    Object.assign(land, { width, height });
  }

  // Finds the box around the light text, from its line boxes rather than its elements, which can be wider.
  function measureLightText(height) {
    const scale = canvas.height / height;
    soft = 140 * scale;
    const frame = container.getBoundingClientRect();
    const boxes = lightText.map((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect();
    });
    if (!boxes.length) {
      copy = [-1e4, -1e4, 0, 0];
      return;
    }
    const left = Math.min(...boxes.map((box) => box.left)) - frame.left;
    const right = Math.max(...boxes.map((box) => box.right)) - frame.left;
    const top = Math.min(...boxes.map((box) => box.top)) - frame.top;
    const bottom = Math.max(...boxes.map((box) => box.bottom)) - frame.top;
    copy = [
      ((left + right) / 2) * scale,
      (height - (top + bottom) / 2) * scale,
      ((right - left) / 2) * scale,
      ((bottom - top) / 2) * scale,
    ];
  }

  function resize() {
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height || gl.isContextLost()) return;
    ratio = Math.min(devicePixelRatio, 2);
    // Setting the size of a canvas clears it, even to the same size.
    const size = { width: Math.floor(width * ratio), height: Math.floor(height * ratio) };
    for (const side of ['width', 'height']) if (canvas[side] !== size[side]) canvas[side] = size[side];
    // Narrow screens widen the view so the peaks on both sides stay in frame.
    const tanY = Math.max(designTan, Math.tan((44 * Math.PI) / 360) / (width / height));
    aspect = width / height;
    view = [tanY * aspect, tanY];
    pixels = canvas.height / (2 * tanY);
    flakeCount = Math.round(Math.min(Math.max((width * height) / 700, 200), flakes.max));
    measureLightText(height);
    const key = [canvas.width, canvas.height, ...copy].join();
    clearTimeout(pending);
    if (key === drawnFor) return;
    // The first image of the land is drawn at once. Drawing it can take a second on a slow GPU, so later ones wait
    // until the size stops changing, as while a window is dragged; until then each frame stretches the last image.
    if (!drawnFor) {
      drawLand();
      drawnFor = key;
      return;
    }
    pending = setTimeout(() => {
      if (gl.isContextLost()) return;
      drawLand();
      drawnFor = key;
      if (!frame) draw();
    }, 150);
  }

  const startedAt = performance.now();
  let visible = true;
  // Each frame copies the image of the land, then draws the snow and the bokeh over it.
  function draw() {
    if (!drawnFor || gl.isContextLost()) return;
    const { width, height } = canvas;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // After the page shows a frame, the browser clears the canvas before the next draw or clear, but not before a
    // copy. Clearing first keeps that pending clear from wiping out the copied land when the snow is drawn.
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, land.framebuffer);
    const filter = land.width === width && land.height === height ? gl.NEAREST : gl.LINEAR;
    gl.blitFramebuffer(0, 0, land.width, land.height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, filter);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    // A still frame shows the flakes mid-fall rather than gathered at their starting points.
    const time = reducedMotion.matches ? 40 : 40 + (performance.now() - startedAt) / 1000;
    use.snow({ view, time, pixels, copy, soft, night });
    gl.drawArrays(gl.POINTS, 0, flakeCount);
    use.bokeh({ time, ratio, aspect, copy, soft, night });
    gl.drawArrays(gl.POINTS, 0, layers.bokeh.count);
    container.classList.add('is-drawn');
  }
  function loop() {
    draw();
    frame = requestAnimationFrame(loop);
  }
  function update() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (reducedMotion.matches || !visible) draw();
    else loop();
  }
  function refresh() {
    resize();
    draw();
  }

  // Size the view before either observer can draw the first frame. Web fonts can move the light text once they load.
  prepare();
  resize();
  new ResizeObserver(refresh).observe(container);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  }).observe(container);
  reducedMotion.addEventListener('change', update);
  window.addEventListener('themechange', ({ detail }) => {
    night = Number(detail === 'dark');
    drawnFor = ''; // Repaint immediately, including a still frame when motion is reduced.
    refresh();
  });
  document.fonts.ready.then(refresh);
  // Moving the window to a screen with another pixel density keeps its size in CSS pixels, so only this notices.
  function watchDensity() {
    const density = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    const onChange = () => {
      refresh();
      watchDensity();
    };
    density.addEventListener('change', onChange, { once: true });
  }
  watchDensity();
}

await start();
