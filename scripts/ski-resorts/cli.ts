import { existsSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { bounds, csv, geojson, point, readCatalog, validateCatalog } from './catalog.ts';
import { generate } from './generate.ts';
import { checksum, download, elevation, loadSnapshot } from './gsi.ts';
import { reviewData, reviewPage, validateAnswers } from './review.ts';
import { inside, reconcile, survey } from './survey.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { run: { type: 'string', default: 'current' }, national: { type: 'boolean' }, answers: { type: 'string' } },
});
const [step] = positionals;
if (
  positionals.length !== 1 ||
  !['download', 'extract', 'match', 'generate', 'validate', 'diff', 'update', 'review'].includes(step) ||
  (values.answers !== undefined && (step !== 'review' || !values.answers)) ||
  !/^[a-zA-Z0-9][\w-]*$/.test(values.run)
) {
  throw Error(
    'Usage: npm run ski -- download|extract|match|generate|validate|diff|update|review [--run NAME] [--national] [--answers CSV (review only)]',
  );
}
const output = join('.tmp/ski-resorts', values.run);
const proposal = join(output, 'proposed.csv');
// A failed replay must never leave a previous proposal next to new diagnostics.
if (['generate', 'diff', 'update'].includes(step)) await rm(proposal, { force: true });
const directory = join(output, 'tiles');
const catalog = readCatalog('data/ski-resorts');
const boxes = catalog.resorts.map(bounds);
const save = (file: string, body: string) => writeFile(join(output, file), body);
const json = (data: unknown) => JSON.stringify(data, null, 2) + '\n';
const log = (key: string, n: number) => console.log(`${key}: ${n}`);

async function run() {
  if (step === 'validate') {
    log('Resorts', catalog.resorts.length);
    log('Published points', catalog.published.length);
    return;
  }
  if (step === 'update' || step === 'download') {
    if (existsSync(join(directory, 'snapshot.json')))
      throw Error('Snapshot already exists. Choose a new --run NAME or reuse it with generate.');
    await download(directory, boxes, values.national ?? false);
    if (step === 'download') return;
  }
  const tiles = await loadSnapshot(directory, boxes);
  if (values.national && !tiles.snapshot.national) throw Error('This snapshot covers local windows only');
  const { discovery, observations } = survey(tiles, catalog.resorts);
  const { files, ...metadata } = tiles.snapshot;
  const version = metadata.etag.replaceAll('"', '');
  if (step !== 'review') {
    const coverage = catalog.resorts.map((r) => {
      const lines = observations.filter((o) => o.resorts.includes(r.resort_id));
      return {
        resort_id: r.resort_id,
        name_ja: r.name_ja,
        z13: discovery.filter((l) => l.coordinates.some((p) => inside(p, r))).length,
        z16: lines.length,
        incomplete: lines.filter((l) => l.incomplete).length,
        shared: lines.filter((l) => l.resorts.length > 1).length,
      };
    });
    await save('source-versions.json', json({ ...metadata, snapshot_sha256: checksum(JSON.stringify(files)) }));
    await save('coverage.csv', csv(coverage, ['resort_id', 'name_ja', 'z13', 'z16', 'incomplete', 'shared']));
    await save('discovery.json', json(discovery));
    await save('observations.json', json(observations));
    log('Z13 discovery lines', discovery.length);
    log('Z16 detail lines', observations.length);
    if (step === 'extract') return;
  }
  const result = reconcile(catalog, observations, version);
  if (step !== 'review') {
    await save('lifts.geojson', geojson(result.lifts));
    await save('matches.csv', csv(result.changes, ['lift_id', 'observation_id', 'action', 'candidates', 'resorts']));
    await save('resort-lifts.csv', csv(result.links, ['resort_id', 'area_id', 'lift_id', 'role', 'source_id']));
    if (step === 'match') return;
  }
  const review = { ...catalog, links: result.links, lifts: result.lifts };
  const { diagnostics, candidates, proposed, diff } = generate(review, observations, (p) => elevation(p, tiles.images));
  if (step === 'review') {
    const ids = new Set(diagnostics.filter((d) => d.severity !== 'WARNING').map((d) => d.resort_id));
    const data = reviewData(catalog, observations, ids, version);
    if (values.answers) {
      log('Validated answers', validateAnswers(data, await readFile(values.answers, 'utf8')));
    } else {
      await save('review.html', reviewPage(data));
      log('Review resorts', data.resorts.length);
      console.log(join(output, 'review.html'));
    }
    return;
  }
  const columns = Object.keys(point.shape);
  await save('diagnostics.csv', csv(diagnostics, ['resort_id', 'area_id', 'severity', 'reason']));
  await save('candidates.csv', csv(candidates, columns));
  await save(
    'diff.csv',
    csv(diff, [
      'point_id',
      'change',
      'old_lon',
      'old_lat',
      'old_m',
      'new_lon',
      'new_lat',
      'new_m',
      'distance_m',
      'delta_m',
      'old_lift',
      'new_lift',
    ]),
  );
  log('Review resorts', new Set(diagnostics.filter((d) => d.severity === 'REVIEW').map((d) => d.resort_id)).size);
  log('Candidate points', candidates.length);
  if (diagnostics.some((d) => d.severity === 'ERROR')) throw Error(`Check ${output}/diagnostics.csv`);
  validateCatalog({ ...review, published: proposed });
  await save('proposed.csv.partial', csv(proposed, columns));
  await rename(proposal + '.partial', proposal);
  log('Proposed points', proposed.length);
  if (step === 'diff') console.table(diff.filter((d) => d.change !== 'unchanged'));
  console.log(`Review ${output}. Committed data was left untouched.`);
}

await run();
