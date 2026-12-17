import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { decodeUpperAir } from '@powdercrawl/snow-data/jma/upper-air';
import { upperAirStations } from '@powdercrawl/snow-data/stations/upper-air';

import { relativeHumidityPercent } from '../packages/snow-data/src/query/upper-air';

function fixture(name = 'IUKC61') {
  return readFileSync(new URL('./fixtures/jma/upper-air/' + name + '.bufr', import.meta.url));
}

// Modify one Section 4 field of the Sapporo fixture, including unaligned fields.
function setBits(bytes: Buffer, start: number, width: number, code: number) {
  for (let i = 0; i < width; i++) {
    const offset = 66 + Math.floor((start + i) / 8);
    const mask = 128 >> ((start + i) % 8);
    if (code & (1 << (width - 1 - i))) bytes[offset] |= mask;
    else bytes[offset] &= ~mask;
  }
}

const at850 = 758 + 251 * 168;
const at700 = 758 + 473 * 168;

test('JMA high-resolution station numbers cover the 16 domestic soundings exactly once', () => {
  assert.deepEqual(
    upperAirStations.map((s) => s.number),
    Array.from({ length: 16 }, (_, i) => 60 + i),
  );
  assert.equal(new Set(upperAirStations.map((s) => s.wmoId)).size, 16);
});

test('Sapporo intermediate and completion reports agree with ecCodes including the previous-day launch and level times', () => {
  for (const name of ['IUKC61', 'IUSC61']) {
    assert.deepEqual(decodeUpperAir(fixture(name)), {
      wmoId: '47412',
      referenceAt: Date.parse('2026-12-17T00:00:00Z'),
      launchAt: Date.parse('2026-12-16T23:30:15Z'),
      serialNumber: '5120176',
      ascensionNumber: 733,
      releaseNumber: 1,
      bulletin: name + 'RJTD',
      bbb: '',
      updateSequence: 0,
      levels: [
        {
          pressureHpa: 850,
          offsetSeconds: 248,
          temperatureCentiK: 27155,
          dewPointCentiK: 23891,
          heightGpm: 1479,
          windDirectionDeg: 178,
          windSpeedTenths: 76,
        },
        {
          pressureHpa: 700,
          offsetSeconds: 468,
          temperatureCentiK: 26015,
          dewPointCentiK: 23258,
          heightGpm: 2990,
          windDirectionDeg: 178,
          windSpeedTenths: 134,
        },
        {
          pressureHpa: 500,
          offsetSeconds: 841,
          temperatureCentiK: 24965,
          dewPointCentiK: 24829,
          heightGpm: 5506,
          windDirectionDeg: 241,
          windSpeedTenths: 213,
        },
      ],
    });
  }
});

test('the two Shionomisaki releases share a nominal time and revision but have distinct radiosonde identities', () => {
  const first = decodeUpperAir(fixture('IUSC68-1'));
  const interim = decodeUpperAir(fixture('IUKC68-2'));
  const second = decodeUpperAir(fixture('IUSC68-2'));
  for (const report of [first, interim, second]) {
    assert.equal(report.wmoId, '47778');
    assert.equal(report.referenceAt, Date.parse('2026-12-16T00:00:00Z'));
    assert.equal(report.bbb, '');
    assert.equal(report.updateSequence, 0);
  }
  assert.deepEqual(
    [first, second].map(({ releaseNumber, ascensionNumber, serialNumber, launchAt }) => [
      releaseNumber,
      ascensionNumber,
      serialNumber,
      launchAt,
    ]),
    [
      [1, 850, '6201203', Date.parse('2026-12-15T23:32:05Z')],
      [2, 851, '6200831', Date.parse('2026-12-16T00:43:39Z')],
    ],
  );
  assert.deepEqual(interim, { ...second, bulletin: 'IUKC68RJTD' });
  assert.deepEqual(
    first.levels.map((l) => l.temperatureCentiK),
    [28025, 27095, 25665],
  );
  assert.deepEqual(
    second.levels.map((l) => l.temperatureCentiK),
    [28035, 27125, 25745],
  );
});

test('radiosonde serial numbers preserve leading zeros and reject malformed IA5', () => {
  const bytes = fixture();
  bytes.write('00AB-01', 66);
  assert.equal(decodeUpperAir(bytes).serialNumber, '00AB-01');
  bytes.fill(0x20, 66, 86);
  assert.equal(decodeUpperAir(bytes).serialNumber, null);
  bytes[66] = 0xff;
  assert.throws(() => decodeUpperAir(bytes), /serial number/);
});

test('selects only the standard level at Tateno and leaves Fukuoka’s absent 500 hPa level out', () => {
  const tateno = decodeUpperAir(fixture('IUKC65'));
  assert.deepEqual(
    tateno.levels.filter((l) => l.pressureHpa === 850).map((l) => l.temperatureCentiK),
    [27855],
  );
  assert.deepEqual(
    decodeUpperAir(fixture('IUKC69')).levels.map((l) => l.pressureHpa),
    [850, 700],
  );
});

test('a synthetic correction can carry both BBB and a nonzero BUFR update sequence', () => {
  const bytes = fixture();
  const corrected = Buffer.concat([bytes.subarray(0, 18), Buffer.from(' CCA'), bytes.subarray(18)]);
  corrected[25 + 16] = 1;
  assert.deepEqual(decodeUpperAir(corrected), { ...decodeUpperAir(bytes), bbb: 'CCA', updateSequence: 1 });
});

test('returns null for each all-ones field without decoding its reference value or inventing a timestamp', () => {
  const bytes = fixture();
  bytes.fill(0xff, 66, 86);
  setBits(bytes, 160, 14, 0x3fff);
  setBits(bytes, 174, 3, 7);
  setBits(bytes, 570, 6, 63);
  for (const [offset, width] of [
    [0, 15],
    [47, 17],
    [115, 16],
    [131, 16],
    [147, 9],
    [156, 12],
  ]) {
    setBits(bytes, at850 + offset, width, (1 << width) - 1);
  }
  const sounding = decodeUpperAir(bytes);
  assert.equal(sounding.serialNumber, null);
  assert.equal(sounding.ascensionNumber, null);
  assert.equal(sounding.releaseNumber, null);
  assert.equal(sounding.launchAt, null);
  assert.deepEqual(sounding.levels[0], {
    pressureHpa: 850,
    offsetSeconds: null,
    temperatureCentiK: null,
    dewPointCentiK: null,
    heightGpm: null,
    windDirectionDeg: null,
    windSpeedTenths: null,
  });
  assert.equal(sounding.levels[1].temperatureCentiK, 26015);
  setBits(bytes, at700 + 15, 18, 0x3ffff);
  assert.deepEqual(
    decodeUpperAir(bytes).levels.map((l) => l.pressureHpa),
    [850, 500],
  );
});

test('allows a launch up to 12 hours either side of the nominal time, including across midnight', () => {
  for (const day of [16, 17]) {
    const bytes = fixture();
    setBits(bytes, 553, 6, day);
    setBits(bytes, 559, 5, 12);
    setBits(bytes, 564, 6, 0);
    setBits(bytes, 570, 6, 0);
    assert.equal(decodeUpperAir(bytes).launchAt, Date.UTC(2026, 11, day, 12));
    setBits(bytes, 559, 5, day === 16 ? 11 : 12);
    setBits(bytes, 564, 6, day === 16 ? 59 : 0);
    setBits(bytes, 570, 6, day === 16 ? 59 : 1);
    assert.throws(() => decodeUpperAir(bytes), /launch time/);
  }
});

test('allows zero elapsed seconds and rejects a standard level before launch', () => {
  const bytes = fixture();
  setBits(bytes, at850, 15, 8192);
  assert.equal(decodeUpperAir(bytes).levels[0].offsetSeconds, 0);
  setBits(bytes, at850, 15, 8191);
  assert.throws(() => decodeUpperAir(bytes), /elapsed time/);
});

test('keeps 0 and 360 distinct and rejects unsupported directions', () => {
  const bytes = fixture();
  for (const degrees of [0, 360]) {
    setBits(bytes, at850 + 147, 9, degrees);
    assert.equal(decodeUpperAir(bytes).levels[0].windDirectionDeg, degrees);
  }
  setBits(bytes, at850 + 147, 9, 361);
  assert.throws(() => decodeUpperAir(bytes), /wind direction/);
});

test('rejects malformed framing, unexpected layouts, wrong station and inconsistent dates', () => {
  assert.throws(() => decodeUpperAir(fixture().subarray(0, -1)), /envelope/);
  const cases: [number, number, RegExp][] = [
    [3, 65, /GTS header/],
    [5, 50, /station/],
    [12, 50, /nominal time/],
    [21 + 7, 3, /envelope/],
    [21 + 13, 35, /identification/],
    [21 + 21, 41, /identification/],
    [21 + 25, 13, /date/],
    [21 + 35, 2, /descriptors/],
    [21 + 36, 0xc0, /descriptors/],
    [21 + 40, 0, /descriptors/],
    [21 + 41, 1, /data length/],
    [fixture().length - 1, 0, /envelope/],
  ];
  for (const [index, value, error] of cases) {
    const bytes = fixture();
    bytes[index] = value;
    assert.throws(() => decodeUpperAir(bytes), error);
  }
});

test('bounds-checks both delayed replications and rejects ambiguous standard levels', () => {
  const bytes = fixture();
  setBits(bytes, 742, 16, 65535);
  assert.throws(() => decodeUpperAir(bytes), /level count/);
  setBits(bytes, 742, 16, 2569);
  setBits(bytes, 758 + 168 * 2569, 8, 1);
  assert.throws(() => decodeUpperAir(bytes), /shear count/);
  const duplicate = fixture();
  setBits(duplicate, at700 + 33, 14, 8500);
  assert.throws(() => decodeUpperAir(duplicate), /duplicate/);
});

test('only standard levels contribute dew points and humidity, even above 100%', () => {
  for (const [name, pressure, dew, percent] of [
    ['IUKC65', 850, 27854, 99.9],
    ['IUKC65', 700, 27159, 100.3],
    ['IUKC69', 700, 27159, 100.3],
  ] as const) {
    const levels = decodeUpperAir(fixture(name)).levels.filter((l) => l.pressureHpa === pressure);
    assert.deepEqual(
      levels.map((l) => l.dewPointCentiK),
      [dew],
    );
    assert.equal(Number(relativeHumidityPercent(levels[0].temperatureCentiK, dew)?.toFixed(1)), percent);
  }
});

test('liquid-water humidity uses unrounded temperatures throughout the open range', () => {
  assert.equal(relativeHumidityPercent(27315, 27315), 100);
  // Independent Python calculations, including a freezing-point crossing and a very cold profile.
  for (const [t, td, expected] of [
    [27316, 27314, 99.85475432393613],
    [15000, 14000, 6.01558245579461],
    [27155, 27159, 100.29495525282996],
    [24965, 24829, 88.54441152582181],
  ]) {
    const rh = relativeHumidityPercent(t, td);
    assert.ok(rh !== null && Math.abs(rh - expected) < 1e-10);
  }
  for (const bad of [null, 12300, 12299, 33200, 33201, NaN, Infinity, -Infinity]) {
    assert.equal(relativeHumidityPercent(bad, 27315), null);
    assert.equal(relativeHumidityPercent(27315, bad), null);
  }
});
