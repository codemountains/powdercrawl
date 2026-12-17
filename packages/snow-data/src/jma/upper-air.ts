import { upperAirStations } from '../stations/upper-air.ts';
import { HOUR } from './source.ts';

const soundingInterval = 12 * HOUR;

export interface UpperAirLevel {
  pressureHpa: 850 | 700 | 500;
  offsetSeconds: number | null;
  temperatureCentiK: number | null;
  heightGpm: number | null;
  windDirectionDeg: number | null;
  windSpeedTenths: number | null;
}

function requireBufr(valid: boolean, field: string): asserts valid {
  if (!valid) throw new Error('Invalid or unsupported upper-air BUFR: ' + field);
}

function timestamp(year: number, month: number, day: number, hour: number, minute: number, second: number) {
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  requireBufr(
    date.getUTCFullYear() === year &&
      date.getUTCMonth() + 1 === month &&
      date.getUTCDate() === day &&
      date.getUTCHours() === hour &&
      date.getUTCMinutes() === minute &&
      date.getUTCSeconds() === second,
    'date',
  );
  return date.getTime();
}

// JMA high-resolution land reports only. Validate every section that fixes the
// bit layout before using offsets from WMO Table D sequences 301128 + 309052.
export function decodeUpperAir(bytes: Uint8Array) {
  const lineEnd = bytes.subarray(0, 25).indexOf(10);
  requireBufr(lineEnd >= 0, 'GTS header');
  const line = new TextDecoder().decode(bytes.subarray(0, lineEnd + 1));
  const heading = /^(IU[KS]C(6\d|7[0-5])) RJTD (\d{6})(?: ((?:CC|RR|AA)[A-Z]))?\r\r\n$/.exec(line);
  requireBufr(heading !== null, 'GTS header');
  const message = bytes.subarray(lineEnd + 1);
  const v = new DataView(message.buffer, message.byteOffset, message.byteLength);
  const lengthAt = (offset: number) => v.getUint32(offset) >>> 8;
  requireBufr(
    message.length >= 145 &&
      v.getUint32(0) === 0x42554652 && // BUFR
      lengthAt(4) === message.length &&
      message[7] === 4 &&
      v.getUint32(message.length - 4) === 0x37373737, // 7777
    'envelope',
  );
  // Section 1, centre 34, no optional section, category 2/4, table version 40.
  requireBufr(
    lengthAt(8) === 22 &&
      message[11] === 0 &&
      v.getUint16(12) === 34 &&
      v.getUint16(14) === 0 &&
      message[17] === 0 &&
      message[18] === 2 &&
      message[19] === 4 &&
      message[20] === 0 &&
      message[21] === 40 &&
      message[22] === 0,
    'identification',
  );
  const referenceAt = timestamp(v.getUint16(23), message[25], message[26], message[27], message[28], message[29]);
  const stamp = new Date(referenceAt).toISOString().slice(8, 16).replace(/\D/g, '');
  requireBufr(heading[3] === stamp && referenceAt % soundingInterval === 0, 'nominal time');
  // Section 3, one uncompressed subset. Section 4 starts at byte 41.
  requireBufr(
    lengthAt(30) === 11 &&
      message[33] === 0 &&
      v.getUint16(34) === 1 &&
      message[36] === 0x80 &&
      v.getUint16(37) === 0xc180 &&
      v.getUint16(39) === 0xc934,
    'descriptors',
  );
  requireBufr(lengthAt(41) === message.length - 45 && message[44] === 0, 'data length');

  // Each numeric field fits in one unaligned big-endian 32-bit window.
  // The end marker supplies padding for a window spanning the last data byte.
  const bits = (start: number, width: number) =>
    (v.getUint32(45 + (start >>> 3)) >>> (32 - width - (start & 7))) & ((1 << width) - 1);
  const value = (start: number, width: number, reference = 0) => {
    const code = bits(start, width);
    return code === (1 << width) - 1 ? null : code + reference;
  };
  const wmoId = String(bits(420, 7) * 1000 + bits(427, 10));
  const station = upperAirStations.find((s) => s.number === Number(heading[2]));
  requireBufr(station?.wmoId === wmoId, 'station');

  // 001081 is a space-padded IA5 identifier, followed by the 14-bit
  // ascension number (001082) and 3-bit release number (001083).
  const serial = message.subarray(45, 65);
  let serialNumber: string | null = null;
  if (!serial.every((byte) => byte === 0xff)) {
    requireBufr(
      serial.every((byte) => byte >= 0x20 && byte <= 0x7e),
      'radiosonde serial number',
    );
    serialNumber = String.fromCharCode(...serial).trim() || null;
  }
  const ascensionNumber = value(160, 14);
  const releaseNumber = value(174, 3);

  // 008021 = 18 identifies the launch, often on the preceding UTC date.
  const launch = [value(537, 12), value(549, 4), value(553, 6), value(559, 5), value(564, 6), value(570, 6)] as const;
  const launchAt =
    bits(532, 5) === 18 && !launch.includes(null)
      ? timestamp(launch[0]!, launch[1]!, launch[2]!, launch[3]!, launch[4]!, launch[5]!)
      : null;
  requireBufr(launchAt === null || Math.abs(launchAt - referenceAt) <= soundingInterval, 'launch time');
  // 031002 repeats 10 fields (168 bits) per sounding level. The trailing
  // 031001 repeats seven wind shear fields (122 bits), not additional levels.
  const count = bits(742, 16);
  const end = 758 + count * 168;
  const dataBytes = message.length - 49;
  requireBufr(count > 0 && count !== 65535 && end + 8 <= dataBytes * 8, 'level count');
  const shearCount = bits(end, 8);
  requireBufr(shearCount !== 255 && Math.ceil((end + 8 + shearCount * 122) / 8) === dataBytes, 'shear count');

  const levels: UpperAirLevel[] = [];
  for (let pos = 758; pos < end; pos += 168) {
    // 008042 bit 2 identifies standard levels. Ordinary samples may have
    // exactly the same pressure as a standard level in the same report.
    const flags = bits(pos + 15, 18);
    if (!(flags & 0x10000) || flags === 0x3ffff) continue;
    const pressureHpa = bits(pos + 33, 14) / 10;
    if (pressureHpa !== 850 && pressureHpa !== 700 && pressureHpa !== 500) continue;
    requireBufr(!levels.some((level) => level.pressureHpa === pressureHpa), 'duplicate standard level');
    const offsetSeconds = value(pos, 15, -8192);
    requireBufr(offsetSeconds === null || offsetSeconds >= 0, 'elapsed time');
    const windDirectionDeg = value(pos + 147, 9);
    requireBufr(windDirectionDeg === null || windDirectionDeg <= 360, 'wind direction');
    levels.push({
      pressureHpa,
      offsetSeconds,
      heightGpm: value(pos + 47, 17, -1000),
      temperatureCentiK: value(pos + 115, 16),
      windDirectionDeg,
      windSpeedTenths: value(pos + 156, 12),
    });
  }
  return {
    wmoId,
    referenceAt,
    launchAt,
    serialNumber,
    ascensionNumber,
    releaseNumber,
    bulletin: heading[1] + 'RJTD',
    bbb: heading[4] ?? '',
    updateSequence: message[16],
    levels,
  };
}
