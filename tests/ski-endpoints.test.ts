import assert from 'node:assert/strict';
import test from 'node:test';
import { type Endpoint, selectEndpoints } from '../scripts/ski-resorts/endpoints.ts';

// Points on a meridian keep the specified separations in metres.
function point(north: number, elevation: number): Endpoint {
  return [138, 36 + (north * 180) / (Math.PI * 6_371_008.8), elevation];
}

test('empty and duplicate coordinates do not create extra endpoints', () => {
  const top = point(10, 502);
  assert.deepEqual(selectEndpoints([]), []);
  assert.deepEqual(selectEndpoints([point(10, 410), top, [...top]]), [top]);
  assert.deepEqual(selectEndpoints([top], [point(10, 410)]), [point(10, 410)]);
});

test('the most distant high and low endpoints survive even on a small hill', () => {
  const top = point(100, 530);
  const base = point(0, 500);
  const candidates = [point(20, 500), point(90, 530), base, top];
  assert.deepEqual(selectEndpoints(candidates), [top, base]);
  assert.deepEqual(selectEndpoints(candidates.toReversed()), [top, base]);
  assert.deepEqual(selectEndpoints([point(20, 500), base, point(100, 500)]), [base, point(100, 500)]);
});

test('each added point maximizes distance to its nearest selected neighbor, up to four points', () => {
  const top = point(0, 1000);
  const base = point(1000, 500);
  const middle = point(500, 750);
  const next = point(250, 900);
  const candidates = [base, point(600, 730), middle, point(800, 620), top, next];
  const original = structuredClone(candidates);
  assert.deepEqual(selectEndpoints(candidates), [top, next, middle, base]);
  assert.deepEqual(selectEndpoints(candidates.toReversed()), [top, next, middle, base]);
  assert.deepEqual(candidates, original);
});

test('extra points must meet at least one inclusive threshold against every selected point', () => {
  const fixed = [point(0, 800), point(500, 500)];
  for (const candidate of [point(149, 751), point(351, 549)]) {
    assert.deepEqual(selectEndpoints([candidate], fixed), fixed);
  }
  for (const candidate of [point(150, 800), point(351, 550)]) {
    assert.deepEqual(selectEndpoints([candidate], fixed), [fixed[0], candidate, fixed[1]]);
  }
});

test('confirmed points stay together even when close and are sorted without mutating the input', () => {
  const a = point(10, 600);
  const b = point(20, 610);
  const fixed = [a, b];
  const original = structuredClone(fixed);
  assert.deepEqual(selectEndpoints([point(30, 620), point(500, 500)], fixed), [b, a, point(500, 500)]);
  assert.deepEqual(fixed, original);
});
