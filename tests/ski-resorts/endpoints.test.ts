import assert from 'node:assert/strict';
import test from 'node:test';
import { type Endpoint, selectEndpoints } from '../../scripts/ski-resorts/endpoints.ts';

test('a pair requires distinct coordinates and elevations', () => {
  const top: Endpoint = [138, 36, 502];
  assert.deepEqual(selectEndpoints([]), []);
  assert.deepEqual(selectEndpoints([top]), []);
  assert.deepEqual(selectEndpoints([top, [138, 36, 410]]), []);
  assert.deepEqual(selectEndpoints([top, [138, 35.99, 502]]), []);
  assert.deepEqual(selectEndpoints([top, [138, 35.99, NaN]]), []);
});

test('only the highest and lowest endpoints are retained without changing the input', () => {
  const top: Endpoint = [138, 36, 1000];
  const base: Endpoint = [138, 35.99, 500];
  const candidates: Endpoint[] = [base, [138, 36.03, 700], top, [138, 35.95, 600], [...top]];
  const original = structuredClone(candidates);
  assert.deepEqual(selectEndpoints(candidates), [top, base]);
  assert.deepEqual(candidates, original);
});

test('the most distant pair wins when both extremes occur more than once', () => {
  const top: Endpoint = [138, 36.001, 530];
  const base: Endpoint = [138, 36, 500];
  const candidates: Endpoint[] = [[138, 36.0002, 500], [138, 36.0009, 530], base, top];
  assert.deepEqual(selectEndpoints(candidates), [top, base]);
  assert.deepEqual(selectEndpoints(candidates.toReversed()), [top, base]);
});

test('coordinates break equal distance ties independently of input order', () => {
  const west: Endpoint = [137.99, 36, 530];
  const east: Endpoint = [138.01, 36, 530];
  const base: Endpoint = [138, 36, 500];
  assert.deepEqual(selectEndpoints([east, base, west]), [west, base]);
  assert.deepEqual(selectEndpoints([west, base, east]), [west, base]);
});
