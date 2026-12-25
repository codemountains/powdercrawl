import assert from 'node:assert/strict';
import test from 'node:test';
import { stringify } from 'csv-stringify/sync';
import type { Catalog } from '../../scripts/ski-resorts/catalog.ts';
import { reviewData, reviewPage, validateAnswers } from '../../scripts/ski-resorts/review.ts';
import type { Observation } from '../../scripts/ski-resorts/survey.ts';

const id = 'ski-000001';
const ids = new Set([id]);
function catalog(): Catalog {
  return {
    resorts: [
      {
        resort_id: id,
        source_id: 'operator',
        name_ja: '雪山',
        name_en: '',
        prefecture_code: '01',
        municipality_code: '01100',
        west: 140,
        south: 42,
        east: 141,
        north: 43,
        upper_m: null,
        base_m: null,
        selection: 'pending',
        status: 'unverified',
      },
    ],
    sources: [{ source_id: 'operator', url: 'https://example.com/', verified_at: '2026-01-15' }],
    areas: [],
    lifts: [],
    links: [],
    overrides: [],
    published: [],
  };
}
const upper: Observation = {
  id: 'obs-b',
  coordinates: [
    [140.01, 42.02],
    [140.01, 42.01],
  ],
  start_m: 900,
  end_m: 600,
  resorts: [id],
};
const lower: Observation = {
  id: 'obs-a',
  coordinates: [
    [140.01, 42],
    [140.01, 42.01],
  ],
  start_m: 450,
  end_m: 600,
  resorts: [id],
};
const routes = [upper, lower];

test('review hints sort line numbers independently of direction and input order without approving points', () => {
  const data = catalog();
  const review = reviewData(data, routes, ids, 'v1');
  const [r] = review.resorts;
  assert.equal(r.prefecture, '北海道');
  assert.deepEqual(
    r.lines.map((l) => l[0]),
    ['obs-a', 'obs-b'],
  );
  assert.deepEqual(r.lines[1][3], [140.01, 42.02, 900]);
  assert.deepEqual([r.up, r.down], ['obs-b', 'obs-a']);
  assert.deepEqual(review, reviewData(data, [lower, upper], ids, 'v1'));
  assert.notEqual(review.version, reviewData(data, routes, ids, 'v2').version);
  assert.notEqual(review.version, reviewData(data, [{ ...upper, start_m: 901 }, lower], ids, 'v1').version);
  assert.deepEqual(reviewData(data, routes, new Set(), 'v1').resorts, []);
  assert.deepEqual(reviewData(data, [], ids, 'v1').resorts, []);
  assert.deepEqual(data, catalog());
});

test('unresolved, shared and parallel routes cannot be accepted as a suggested pair', () => {
  for (const [observations, reason] of [
    [[{ ...upper, suspended: true }], '設備要確認'],
    [[{ ...upper, incomplete: true }], '設備要確認'],
    [[{ ...upper, end_m: null }], '設備要確認'],
    [[{ ...upper, resorts: [id, 'ski-000002'] }], '隣接施設'],
    [[upper, { ...upper, id: 'obs-other' }], '近接索道'],
    [[upper, { ...lower, end_m: 900 }], '同標高'],
  ] as [Observation[], string][]) {
    const [r] = reviewData(catalog(), observations, ids, 'v1').resorts;
    assert.equal(r.category, reason);
    assert.equal(r.up, '');
    assert.equal(r.down, '');
  }
  const data = catalog();
  data.resorts[0].base_m = 481;
  assert.equal(reviewData(data, routes, ids, 'v1').resorts[0].category, '標高差');
  data.resorts[0].status = 'suspended';
  assert.equal(reviewData(data, routes, ids, 'v1').resorts[0].category, '休止情報');
});

test('the single-file page embeds the original data without interpreting HTML or template markers', () => {
  const data = catalog();
  data.resorts[0].name_ja = '山 </script><script>oops()</script> $& __CLIENT__';
  const review = reviewData(data, routes, ids, 'v1');
  const html = reviewPage(review);
  assert.ok(!html.includes('<script>oops()'));
  assert.match(html, /回答CSVを保存/);
  assert.match(html, /createObjectURL/);
  assert.match(html, /<style>\s*\*/);
  assert.deepEqual(JSON.parse(html.match(/id="payload">([\s\S]*?)<\/script>/)![1]), review);
});

test('answers are bound to a review, resort, numbered lines and the exact proposed observations', () => {
  const review = reviewData(catalog(), routes, ids, 'v1');
  const row = [
    review.version,
    id,
    '北海道',
    '雪山',
    '候補どおり',
    '2',
    '1',
    'obs-b',
    'obs-a',
    'https://example.com/',
    'memo, "two"\nlines',
  ];
  const check = (...rows: string[][]) =>
    validateAnswers(review, stringify([review.columns, ...rows], { bom: true, record_delimiter: '\r\n' }));
  assert.equal(check(row), 1);
  assert.equal(check([...row.slice(0, 4), '保留', '', '', '', '', '', '保留理由']), 1);
  assert.throws(() => check(), /nonempty/);
  assert.throws(() => check(row, row), /duplicate/);
  for (const [i, invalid] of [
    'older',
    'ski-000002',
    '東京都',
    '別の山',
    '不明',
    '1',
    '01',
    'obs-new',
    '',
    'file:///other',
  ].entries()) {
    assert.throws(() => check(row.with(i, invalid)), /Review row 2/);
  }
  const swapped = [...row.slice(0, 5), '1', '2', 'obs-a', 'obs-b', ...row.slice(9)];
  assert.throws(() => check(swapped), /proposed pair/);
  assert.equal(check(swapped.with(4, '修正あり')), 1);
});
