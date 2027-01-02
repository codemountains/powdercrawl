import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readCatalog } from '../ski-resorts/catalog.ts';
import { assignIds, buildMaster, previewFiles, previousIds, readReview, reviewFiles } from './master.ts';
import { readSurvey } from './survey.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { write: { type: 'boolean' } } });
const [step] = positionals;
if (positionals.length !== 1 || !(step === 'build' || (step === 'validate' && !values.write))) {
  throw Error('Usage: npm run cameras -- build [--write] | validate');
}

const root = 'data/live-cameras';
const master = join(root, 'master.json');
const survey = readSurvey(root, readCatalog('data/ski-resorts').resorts);
const review = readReview(root);
const allocated = assignIds(review, existsSync(master) ? previousIds(master) : []);
const cameras = buildMaster(review, survey);
const biome = fileURLToPath(import.meta.resolve('@biomejs/biome/bin/biome'));
const json = execFileSync(process.execPath, [biome, 'format', '--stdin-file-path=' + master], {
  input: JSON.stringify(cameras),
  encoding: 'utf8',
});
if (step === 'validate') {
  if (allocated || json !== readFileSync(master, 'utf8')) throw Error('Rebuild the live camera master');
} else {
  const output = values.write ? root : '.tmp/live-cameras';
  mkdirSync(output, { recursive: true });
  const files = { ...(allocated ? reviewFiles(review) : {}), ...(!values.write ? previewFiles(cameras, survey) : {}) };
  for (const [file, contents] of Object.entries(files)) writeFileSync(join(output, file), contents);
  writeFileSync(join(output, 'master.json'), json);
  console.log(join(output, 'master.json'));
}
const active = cameras.filter((c) => c.status !== 'retired');
console.log({
  allocated,
  activeCameras: active.length,
  retired: cameras.length - active.length,
  resorts: new Set(active.flatMap((c) => c.resorts.map((r) => r.resort_id))).size,
  verified: cameras.filter((c) => c.status === 'verified').length,
  candidates: cameras.filter((c) => c.status === 'candidate').length,
  feeds: active.flatMap((c) => c.feeds).length,
  pageOnly: active.filter((c) => !c.feeds.length).length,
  withGauges: active.filter((c) => c.gauges.length).length,
  heldSources: review.sources.filter((s) => !s.camera_id).length,
});
