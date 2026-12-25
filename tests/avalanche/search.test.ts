import assert from 'node:assert/strict';
import test from 'node:test';
import { containingAreas } from '../../apps/worker/src/avalanche/geometry';
import { parseSelection, type Selection, search } from '../../apps/worker/src/avalanche/service';
import { avalancheData, avalancheEnv } from '../support/avalanche';

const now = Date.parse('2026-12-25T21:59:59+09:00');
const origin = 'https://powder.example';
const lookup = (input: Selection, env = avalancheEnv(now)) => search(env, origin, 'ja', input);

test('the four search modes find the same area without sending a location upstream', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const env = avalancheEnv(now);
  const requests = t.mock.method(env.HEARTBEAT, 'avalanche');
  for (const input of [
    { region: 'テスト山域' },
    { region: 'test RANGE' },
    { region: 'demo' },
    { query: '白馬岳' },
    { query: '白馬八方尾根スキー場', point: 'base' as const },
    { latitude: 36.71, longitude: 137.7 },
  ]) {
    const result = await lookup(input, env);
    assert.equal(result.status, 'ok');
    assert.equal(result.region?.code, 'demo');
    assert.equal(result.bulletin?.treeline.level, 1);
    assert.equal(result.bulletin?.below_treeline.level, null);
    assert.doesNotMatch(result.url, /latitude|longitude/);
    if (input.point) assert.equal(result.place?.point, 'base');
  }
  const calls = requests.mock.calls.map((c) => c.arguments);
  assert.equal(calls.filter(([source]) => source === 'areas').length, 3);
  for (const args of calls) assert.deepEqual(args, args[0] === 'areas' ? ['areas'] : ['ratings', ['demo']]);
  assert.equal((await lookup({ region: 'テスト' })).status, 'regions');
  assert.equal((await lookup({ region: 'unknown' })).status, 'not_found');
  assert.equal((await lookup({ query: 'しろうまだけ' })).status, 'candidates');
});

test('polygon holes, multipolygons, overlaps and boundary points never select a nearby area', () => {
  const geometry = {
    type: 'MultiPolygon' as const,
    coordinates: [
      [
        [
          [1, 1],
          [1, 5],
          [5, 5],
          [5, 1],
          [1, 1],
        ],
        [
          [2, 2],
          [4, 2],
          [4, 4],
          [2, 4],
          [2, 2],
        ],
      ],
      [
        [
          [6, 1],
          [6, 5],
          [8, 3],
          [6, 1],
        ],
      ],
    ],
  };
  const at = (longitude: number, latitude: number) =>
    containingAreas([{ code: 'A', geometry }], { longitude, latitude });
  assert.equal(at(3, 3).codes.size, 0);
  assert.deepEqual([...at(1.5, 3).codes], ['A']);
  for (const [x, y] of [
    [1, 1],
    [4, 2],
    [4, 3],
    [3, 5],
    [7, 4],
    [8, 3],
  ])
    assert.equal(at(x, y).onBoundary, true);
  assert.equal(at(7, 3).codes.size, 1);
  assert.equal(at(8.01, 3).codes.size, 0);
  assert.equal(at(5.5, 3).codes.size, 0);
});

test('overlaps require an explicit choice and a missing area does not become outside coverage', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const data = avalancheData(now);
  const env = avalancheEnv(now);
  env.AVALANCHE_REGION_CODES = 'demo,second';
  data.ratings.push({ ...data.ratings[0], code: 'second', name_ja: '別の区域' });
  const shape = data.areas.features[0];
  data.areas.features.push({ ...shape, properties: { ...shape.properties, code: 'second' } });
  t.mock.method(env.HEARTBEAT, 'avalanche', async (kind: keyof typeof data) => data[kind]);
  const result = await lookup({ query: '白馬岳' }, env);
  assert.equal(result.status, 'ambiguous');
  assert.deepEqual(
    result.regions.map((r) => r.code),
    ['demo', 'second'],
  );
  assert.equal(result.bulletin, undefined);
  data.areas.features.pop();
  assert.equal((await lookup({ query: '白馬岳' }, env)).status, 'unavailable');
  assert.equal((await lookup({ region: 'second' }, env)).status, 'ok');
  data.ratings.pop();
  assert.equal((await lookup({ query: '白馬岳' }, env)).status, 'unavailable');
  assert.equal((await lookup({ latitude: 0, longitude: 0 }, env)).status, 'unavailable');
});

test('invalid ratings and links only block searches when their region is approved', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const data = avalancheData(now);
  const env = avalancheEnv(now);
  t.mock.method(env.HEARTBEAT, 'avalanche', async (kind: keyof typeof data) => data[kind]);
  const demo = data.ratings[0];
  for (const invalid of [{ alpine: { level: 7, color: '#f7941e' } }, { url_ja: 'invalid' }]) {
    data.ratings[1] = {
      ...demo,
      code: 'second',
      avalanche_information: { ...demo.avalanche_information, ...invalid },
    };
    env.AVALANCHE_REGION_CODES = 'demo';
    assert.deepEqual(
      (await lookup({}, env)).regions.map((region) => region.code),
      ['demo'],
    );
    assert.equal((await lookup({ region: 'demo' }, env)).status, 'ok');
    assert.equal((await lookup({ query: '白馬岳' }, env)).status, 'ok');
    env.AVALANCHE_REGION_CODES = 'demo,second';
    assert.equal((await lookup({ region: 'demo' }, env)).status, 'unavailable');
    assert.equal((await lookup({ region: 'second' }, env)).status, 'unavailable');
  }
});

test('disabled or unapproved lookups and invalid selections do not fetch bulletins', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const env = avalancheEnv(now);
  const requests = t.mock.method(env.HEARTBEAT, 'avalanche');
  env.AVALANCHE_RESORT_IDS = '';
  assert.equal((await lookup({ place_id: 'ski-000360' }, env)).status, 'not_found');
  for (const input of [
    { point: 'base' as const },
    { latitude: 0 },
    { latitude: 91, longitude: 0 },
    { query: '白馬岳', region: 'demo' },
    { region: '' },
    { offset: 1 },
  ])
    await assert.rejects(lookup(input, env), RangeError);
  assert.throws(() => parseSelection(new URLSearchParams('region=a&region=b')), RangeError);
  assert.throws(() => parseSelection(new URLSearchParams('foo=bar')), RangeError);
  assert.equal(requests.mock.callCount(), 0);
  env.AVALANCHE_REGION_CODES = 'different';
  assert.equal((await lookup({ region: 'demo' }, env)).bulletin, undefined);
  env.AVALANCHE_WEB_ENABLED = 'false';
  const before = requests.mock.callCount();
  assert.equal((await lookup({ query: '白馬岳' }, env)).bulletin, undefined);
  assert.equal(requests.mock.callCount(), before);
});

test('the cutoff is checked again after an upstream request crosses 22:00 JST', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const env = avalancheEnv(now);
  const data = avalancheData(now);
  t.mock.method(env.HEARTBEAT, 'avalanche', async () => {
    t.mock.timers.tick(1000);
    return data.ratings;
  });
  const result = await lookup({ region: 'demo' }, env);
  assert.equal(result.status, 'no_bulletin');
  assert.equal(result.bulletin, undefined);
});

test('resort approvals apply before pagination and cannot turn an ambiguous name into an automatic selection', async (t) => {
  const env = avalancheEnv(now);
  const requests = t.mock.method(env.HEARTBEAT, 'avalanche');
  env.AVALANCHE_RESORT_IDS = 'ski-000269';
  for (const query of ['スキー場', '赤倉温泉スキー場']) {
    const result = await lookup({ query }, env);
    assert.equal(result.status, 'candidates');
    assert.deepEqual(
      result.candidates.map((place) => place.id),
      ['ski-000269'],
    );
    assert.equal(result.nextUrl, undefined);
  }
  env.AVALANCHE_REGION_CODES = '';
  assert.equal((await lookup({ region: 'demo' }, env)).status, 'unavailable');
  assert.equal(requests.mock.callCount(), 0);
});
