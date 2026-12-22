import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { bounds, csv, geojson, point, readCatalog, validateCatalog } from './catalog.ts';
import { generate } from './generate.ts';
import { checksum, download, elevation, loadSnapshot } from './gsi.ts';
import { boundaryChecks, extractMaster, masterFiles, relief, validateMaster } from './master.ts';
import { offlinePage, reviewData, reviewPage, validateAnswers } from './review.ts';
import { inside, reconcile, survey, unmappedResorts } from './survey.ts';
import { terrainMap } from './terrain-map.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    run: { type: 'string', default: 'current' },
    national: { type: 'boolean' },
    answers: { type: 'string' },
    write: { type: 'boolean' },
    all: { type: 'boolean' },
  },
});
const [step] = positionals;
if (
  positionals.length !== 1 ||
  !['download', 'extract', 'match', 'generate', 'validate', 'diff', 'update', 'review', 'master'].includes(step) ||
  (values.answers !== undefined && (!['review', 'master'].includes(step) || !values.answers)) ||
  ((values.write || values.all) && step !== 'master') ||
  !/^[a-zA-Z0-9][\w-]*$/.test(values.run)
) {
  throw Error(
    'Usage: npm run ski -- download|extract|match|generate|validate|diff|update|review|master [--run NAME] [--national] [--answers CSV (review or master)] [--write] [--all (master only)]',
  );
}
const output = join('.tmp/ski-resorts', values.run);
const proposal = join(output, 'proposed.csv');
// A failed replay must never leave a previous proposal next to new diagnostics.
if (['generate', 'diff', 'update'].includes(step)) await rm(proposal, { force: true });
const directory = join(output, 'tiles');
const catalog = readCatalog('data/ski-resorts');
const masterPath = join('data/ski-resorts', 'master.csv');
const sourcePath = join('data/ski-resorts', 'source-versions.json');
function committedMaster() {
  const result = spawnSync('git', ['show', 'HEAD:data/ski-resorts/master.csv'], { encoding: 'utf8' });
  if (result.status === 0) return result.stdout;
  // A new checkout or an exported project may have no committed file.
  console.warn('Cannot read master.csv at HEAD. No locations will be marked as committed.');
  return undefined;
}
const loadChecks = async () => boundaryChecks(await readFile('data/ski-resorts/boundary-checks.csv', 'utf8'), catalog);
const boxes = catalog.resorts.map(bounds);
const save = (file: string, body: string) => writeFile(join(output, file), body);
const json = (data: unknown) => JSON.stringify(data, null, 2) + '\n';
const log = (key: string, n: number) => console.log(`${key}: ${n}`);

async function run() {
  if (step === 'validate') {
    log('Survey windows', catalog.resorts.length);
    log('Published points', catalog.published.length);
    await loadChecks();
    const { unmapped_resort_ids: unmapped } = JSON.parse(await readFile(sourcePath, 'utf8'));
    log('Master resorts', validateMaster(catalog, await readFile(masterPath, 'utf8'), unmapped));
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
  const sources = {
    ...metadata,
    snapshot_sha256: checksum(JSON.stringify(files)),
    unmapped_resort_ids: [...unmappedResorts(catalog.resorts, observations)].sort(),
  };
  if (step === 'master') {
    const path = masterPath;
    const context = terrainMap(tiles.detail);
    const sample = (p: [number, number]) => elevation(p, tiles.images);
    const extracted = extractMaster(
      catalog,
      observations,
      context,
      version + ':' + sources.snapshot_sha256,
      await loadChecks(),
      values.all,
    );
    const previous = existsSync(path) ? await readFile(path, 'utf8') : undefined;
    const answers = values.answers ? await readFile(values.answers, 'utf8') : undefined;
    const { master, records, review, ignoredAnswers } = masterFiles(
      catalog,
      extracted,
      sample,
      context,
      previous,
      answers,
      committedMaster(),
    );
    if (ignoredAnswers.length) console.warn('Skipped answers without mapped ropeways: ' + ignoredAnswers.join(', '));
    // A dry run with a partial answer file must leave the original queue intact.
    const render = !answers || values.write;
    const page = render
      ? offlinePage('boundaries', {
          ...review,
          resorts: review.resorts.map((r) => ({ ...r, relief: relief(r.bounds, sample) })),
        })
      : null;
    await save('master.csv', master);
    await save('source-versions.json', json(sources));
    if (values.write) {
      await writeFile(path + '.partial', master);
      await writeFile(sourcePath + '.partial', json(sources));
      await rename(sourcePath + '.partial', sourcePath);
      await rename(path + '.partial', path);
    }
    if (page) {
      const file = values.all ? 'all-boundaries.html' : 'boundaries.html';
      await save(file, page);
      console.log(join(output, file));
    }
    log('Outside master (no mapped ropeways)', extracted.unmapped.size);
    log('Master resorts', records.length);
    for (const status of ['verified', 'estimated', 'needs_review', 'excluded'])
      log(status, records.filter((r) => r.status === status).length);
    log(
      'Points',
      records.reduce((n, r) => n + r.point_count, 0),
    );
    log('Committed resorts', review.resorts.filter((r) => r.committed).length);
    console.log(values.write ? path : join(output, 'master.csv'));
    return;
  }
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
    await save('source-versions.json', json(sources));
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
