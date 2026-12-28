export const colors = {
  water: '#041427',
  clear: '#2c4e40',
  today: '#ffffff',
  earlier: '#0b9de2',
  missing: '#716e70',
};

function rgb(hex) {
  return hex
    .slice(1)
    .match(/../g)
    .map((byte) => Number.parseInt(byte, 16));
}

export const missingTile = new ImageData(Uint8ClampedArray.of(...rgb(colors.missing), 255), 1, 1);

// Match the class indices in scripts/viirs/convert.py, starting with transparent pixels.
const { water, clear, today, earlier, missing } = colors;
const entries = Uint8Array.of(0, 0, 0, ...[water, clear, today, earlier, missing].flatMap(rgb));

// PNG CRC-32 covers the chunk type and data. Every tile uses the same checksum.
const type = new TextEncoder().encode('PLTE');
let crc = 0xffffffff;
for (const byte of [...type, ...entries]) {
  crc ^= byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
}

// Published dates are immutable. Recolor them without decoding or resampling the pixel grid.
export function snowTile(buffer) {
  const png = new DataView(buffer);
  const offset = 8 + 25; // Signature and IHDR precede PLTE in the published tiles.
  if (png.getUint32(offset) !== entries.length || !type.every((byte, i) => png.getUint8(offset + 4 + i) === byte))
    throw new Error('Unexpected snow cover palette');
  new Uint8Array(buffer, offset + 8).set(entries);
  png.setUint32(offset + 8 + entries.length, ~crc);
  return createImageBitmap(new Blob([buffer], { type: 'image/png' }));
}
