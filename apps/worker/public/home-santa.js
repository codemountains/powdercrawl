// Santa's sleigh in the hero scene. home-scene.js loads this file only on December 24 and 25.
const sprite = { width: 300, height: 90, scale: 3, frames: 8 };
const flight = { delay: 1, seconds: 24, every: 32 };
const palettes = {
  day: { ink: '#5c7180', red: '#c4413b', white: '#ffffff' },
  night: { ink: '#a5c2d3', red: '#e8685f', white: '#f4f8fa' },
};

function line(context, width, ...points) {
  context.lineWidth = width;
  context.beginPath();
  for (const [x, y] of points) context.lineTo(x, y);
  context.stroke();
}

function oval(context, x, y, radiusX, radiusY, turn = 0) {
  context.beginPath();
  context.ellipse(x, y, radiusX, radiusY, turn, 0, Math.PI * 2);
  context.fill();
}

function drawReindeer(context, x, y, phase, red) {
  context.save();
  context.translate(x, y - 1.5 * Math.sin(phase));
  for (const [hip, offset] of [
    [-11, 0],
    [-9, 0.7],
    [9, 2.6],
    [11, 3.3],
  ]) {
    const swing = Math.sin(phase + offset) * 0.75;
    const bend = swing + (hip < 0 ? 0.35 : -0.35) - 0.4 * Math.cos(phase + offset);
    const knee = [hip + 8 * Math.sin(swing), 3 + 8 * Math.cos(swing)];
    line(context, 2.1, [hip, 2], knee, [knee[0] + 8 * Math.sin(bend), knee[1] + 8 * Math.cos(bend)]);
  }
  oval(context, 0, 0, 15, 5.8, -0.06);
  line(context, 5.5, [11, -2], [18, -12]);
  oval(context, 21.5, -13.5, 6, 2.9, 0.35);
  line(context, 2.4, [-14, -2], [-17.5, -5]);
  line(context, 1.8, [16, -15], [12.5, -16]);
  line(context, 1.3, [18, -15], [15, -21], [17, -28]);
  line(context, 1.3, [15, -21], [10, -25]);
  line(context, 1.3, [19, -15], [20.5, -21], [24.5, -26]);
  line(context, 1.3, [20.5, -21], [20, -27]);
  if (red) {
    context.fillStyle = red;
    oval(context, 27.5, -11.5, 2, 2);
  }
  context.restore();
}

function drawSleigh(context, { ink, red, white }) {
  // Sack
  oval(context, 32, 35, 15, 16, -0.2);
  line(context, 5, [36, 22], [39, 17]);
  // Santa
  oval(context, 62, 40, 10, 14);
  line(context, 5.5, [64, 35], [77, 39]);
  context.fillStyle = white;
  oval(context, 65, 25.5, 6, 6.5);
  context.fillStyle = red;
  context.beginPath();
  context.moveTo(58, 21);
  context.quadraticCurveTo(58, 9, 47, 13);
  context.quadraticCurveTo(62, 2, 70, 19);
  context.fill();
  context.fillStyle = context.strokeStyle = white;
  line(context, 3.4, [58, 21], [70.5, 18.5]);
  oval(context, 47, 13.5, 2.6, 2.6);
  context.fillStyle = context.strokeStyle = ink;
  // Body and runners
  context.beginPath();
  context.moveTo(10, 34);
  context.quadraticCurveTo(14, 45, 40, 44);
  context.lineTo(72, 45);
  context.quadraticCurveTo(84, 45, 88, 33);
  context.quadraticCurveTo(97, 60, 74, 64);
  context.lineTo(30, 64);
  context.quadraticCurveTo(12, 62, 10, 34);
  context.fill();
  line(context, 2, [32, 63], [30, 73]);
  line(context, 2, [70, 63], [72, 73]);
  context.lineWidth = 2.4;
  context.beginPath();
  context.moveTo(12, 73);
  context.lineTo(84, 73);
  context.quadraticCurveTo(100, 73, 97, 61);
  context.stroke();
}

function drawSprite(night) {
  const canvas = document.createElement('canvas');
  canvas.width = sprite.width * sprite.scale;
  canvas.height = sprite.height * sprite.scale * sprite.frames;
  const context = canvas.getContext('2d');
  const palette = palettes[night ? 'night' : 'day'];
  context.lineCap = context.lineJoin = 'round';
  for (let frame = 0; frame < sprite.frames; frame++) {
    context.setTransform(sprite.scale, 0, 0, sprite.scale, 0, frame * sprite.height * sprite.scale);
    context.fillStyle = context.strokeStyle = palette.ink;
    const phase = (frame / sprite.frames) * Math.PI * 2;
    line(context, 1, [77, 39], [140, 42], [262, 40]);
    drawReindeer(context, 140, 45, phase + 2.4);
    drawReindeer(context, 201, 44, phase + 1.2);
    drawReindeer(context, 262, 43, phase, palette.red);
    drawSleigh(context, palette);
  }
  return canvas;
}

export function createSanta(lightTextShader) {
  return {
    attributes: { position: [new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 2] },
    vertex: `
      in vec2 position;
      uniform vec2 center;
      uniform vec2 size;
      uniform vec2 screen;
      uniform float tilt;
      uniform float pose;
      out vec2 vImage;
      void main() {
        vec2 p = position * size * 0.5;
        p = vec2(p.x * cos(tilt) - p.y * sin(tilt), p.x * sin(tilt) + p.y * cos(tilt));
        gl_Position = vec4((center + p) / screen * 2.0 - 1.0, 0.0, 1.0);
        vImage = vec2(position.x + 1.0, (pose + (1.0 - position.y) * 0.5) * 2.0 / ${sprite.frames.toFixed(1)}) * 0.5;
      }`,
    fragment: `${lightTextShader}
      uniform sampler2D image;
      in vec2 vImage;
      out vec4 fragColor;
      void main() {
        vec4 color = texture(image, vImage);
        if (color.a <= 0.0) discard;
        fragColor = vec4(color.rgb / color.a, color.a * (1.0 - 0.8 * behindText()));
      }`,
  };
}

export function paintSanta(gl, texture, night) {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawSprite(night));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.generateMipmap(gl.TEXTURE_2D);
}

/** The open band of the hero to fly through, in CSS pixels from its top: above the text, or below it on a phone. */
export function findLane(hero) {
  const { top } = hero.getBoundingClientRect();
  const edge = (selector, side) => document.querySelector(selector).getBoundingClientRect()[side] - top;
  const above = edge('.hero-copy h1', 'top');
  return above >= 90 ? [0, above] : [edge('.hero-description', 'bottom'), edge('.hero-actions', 'top')];
}

/** Where the sleigh is, in canvas pixels, or null between two flights. Without a time, it hangs still. */
export function santaAt(seconds, { width, height }, ratio, [top, bottom]) {
  const still = seconds === null;
  if (!still && seconds < flight.delay) return null;
  const progress = still ? 0.16 : ((seconds - flight.delay) % flight.every) / flight.seconds;
  if (progress > 1) return null;
  const across = Math.min(Math.max((width / ratio) * 0.17, 110), 230) * ratio;
  const size = [across, (across * sprite.height) / sprite.width];
  const span = width + across * 1.2;
  const room = (bottom - top - 8) * ratio - size[1];
  const rise = Math.min(Math.max(room, 0), height * 0.12);
  const y = height - ((top + bottom) / 2) * ratio + rise * (Math.sin(progress * Math.PI) - 0.5);
  return {
    center: [progress * span - across * 0.6, y],
    size,
    screen: [width, height],
    tilt: Math.atan((rise * Math.PI * Math.cos(progress * Math.PI)) / span),
    pose: still ? 1 : Math.floor(seconds * 10) % sprite.frames,
  };
}
