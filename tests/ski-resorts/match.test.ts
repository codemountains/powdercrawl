import assert from 'node:assert/strict';
import test from 'node:test';
import { distance, matchRoutes, type Position, type Route } from '../../scripts/ski-resorts/match.ts';

// Test points are offsets in metres east and north of a mountain in Japan.
const degree = (Math.PI * 6_371_008.8) / 180;
function point(east: number, north = 0): Position {
  return [138 + east / (degree * Math.cos(Math.PI / 5)), 36 + north / degree];
}
function lift(id: string, start = 0, end = 200, offset = 0): Route {
  return { id, coordinates: [point(start, offset), point(end, offset)] };
}

test('distance takes longitude first and returns metres', () => {
  assert.ok(Math.abs(distance(point(0), point(300, 400)) - 500) < 0.01);
});

test('a unique reversed lift with small shifts and extra vertices retains its identity', () => {
  const next = { id: 'b', coordinates: [point(200, 4), point(60, 3), point(60, 3), point(0, -4)] };
  assert.deepEqual(matchRoutes([lift('a')], [next]), [
    { previousId: 'a', currentId: 'b', status: 'matched', candidates: [] },
  ]);
});

test('a competing parallel lift blocks even a perfect match, in both directions', () => {
  const pair = [lift('b'), lift('a', 0, 200, 30)];
  assert.deepEqual(matchRoutes([lift('old')], pair), [
    { previousId: 'old', currentId: null, status: 'ambiguous', candidates: ['a', 'b'] },
  ]);
  assert.deepEqual(matchRoutes(pair, [lift('new')]), [
    { previousId: 'b', currentId: null, status: 'ambiguous', candidates: ['new'] },
    { previousId: 'a', currentId: null, status: 'ambiguous', candidates: ['new'] },
  ]);
});

test('the five metre and five percent limits are inclusive, relative to the previous length', () => {
  const shifted = lift('b', 0, 200, 5);
  assert.equal(matchRoutes([lift('a')], [shifted])[0].status, 'matched');
  assert.equal(matchRoutes([lift('a', 0, 100)], [lift('b', 0, 95)])[0].status, 'matched');
  assert.equal(matchRoutes([lift('b', 0, 95)], [lift('a', 0, 100)])[0].status, 'changed');
});

test('splits and mergers include the middle section and never transfer an ID', () => {
  const sections = [lift('a', 0, 60), lift('b', 60, 140), lift('c', 140, 200)];
  assert.deepEqual(matchRoutes([lift('old')], sections), [
    { previousId: 'old', currentId: null, status: 'ambiguous', candidates: ['a', 'b', 'c'] },
  ]);
  for (const row of matchRoutes(sections, [lift('new')])) {
    assert.equal(row.status, 'ambiguous');
    assert.equal(row.currentId, null);
    assert.deepEqual(row.candidates, ['new']);
  }
});

test('a shared terminal alone does not link consecutive lifts, and distant relocations are new', () => {
  const previous = [lift('a'), lift('b', 200, 400)];
  const next = [lift('a'), lift('b', 200, 400, 30.1)];
  assert.deepEqual(matchRoutes(previous, next), [
    { previousId: 'a', currentId: 'a', status: 'matched', candidates: [] },
    { previousId: 'b', currentId: null, status: 'missing', candidates: [] },
    { previousId: null, currentId: 'b', status: 'new', candidates: [] },
  ]);
});

test('endpoint, line deviation and length change each independently block migration', () => {
  const old = lift('a');
  const shifted = { id: 'b', coordinates: [point(5.1), point(0), point(200)] };
  const bent = { id: 'b', coordinates: [point(0), point(100, 5.1), point(200)] };
  const backtrack = { id: 'b', coordinates: [point(0), point(100), point(94), point(200)] };
  for (const current of [shifted, bent, backtrack]) {
    assert.deepEqual(matchRoutes([old], [current]), [
      { previousId: 'a', currentId: null, status: 'changed', candidates: ['b'] },
    ]);
  }
});

test('Hausdorff check catches a shortcut between vertices even if every vertex is shared', () => {
  const arc = [point(0), point(200), point(210, 12), point(220), point(400)];
  const shortcut = arc.toSpliced(2, 0, point(220));
  for (const [a, b] of [
    [arc, shortcut],
    [shortcut, arc],
  ]) {
    assert.equal(matchRoutes([{ id: 'a', coordinates: a }], [{ id: 'b', coordinates: b }])[0].status, 'changed');
  }
});

test('incomplete, suspended or collapsed geometry cannot carry corrections forward', () => {
  for (const damaged of [{ ...lift('a'), incomplete: true }, { ...lift('a'), suspended: true }, lift('a', 0, 0)]) {
    assert.equal(matchRoutes([lift('b')], [damaged])[0].status, 'changed');
    assert.equal(matchRoutes([damaged], [lift('b')])[0].status, 'changed');
  }
  assert.equal(matchRoutes([lift('a', 0, 0)], [lift('b', 0, 0)])[0].status, 'changed');
  assert.equal(matchRoutes([{ id: 'a', coordinates: [] }], [lift('b')])[0].status, 'missing');
});
