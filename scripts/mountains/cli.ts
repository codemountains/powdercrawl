import { existsSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { type DemSample, sampleDem } from './dem.ts';
import { generateMaster, readCatalog, readSamples, samePoint, sampleCsv, validateMaster } from './master.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { write: { type: 'boolean' }, run: { type: 'string' }, all: { type: 'boolean' } },
});
const [step] = positionals;
const run = values.run ?? 'current';
if (
  positionals.length !== 1 ||
  !['generate', 'validate', 'sample'].includes(step) ||
  (step !== 'sample' && (values.all || values.run !== undefined)) ||
  (step === 'validate' && values.write) ||
  !/^[a-zA-Z0-9][\w-]*$/.test(run)
) {
  throw Error('Usage: npm run mountains -- validate | generate [--write] | sample [--all] [--run NAME] [--write]');
}
const root = 'data/mountains';
const output = '.tmp/mountains';

async function save(file: string, body: string) {
  const directory = values.write ? root : output;
  await mkdir(directory, { recursive: true });
  const path = join(directory, file);
  await writeFile(path + '.partial', body);
  await rename(path + '.partial', path);
  console.log(path);
}

if (step === 'sample') {
  const points = readCatalog(root).filter((r) => r.listed_elevation_m === null);
  const previous = values.all || !existsSync(join(root, 'dem.csv')) ? new Map<string, DemSample>() : readSamples(root);
  const pending = points.filter((r) => !samePoint(r, previous.get(r.mountain_id)));
  console.log(`Sampling ${pending.length} of ${points.length} representative points`);
  const samples = await sampleDem(pending, join(output, run, 'tiles'));
  for (const s of samples) previous.set(s.mountain_id, s);
  const result = points.map((r) => previous.get(r.mountain_id)!);
  await save('dem.csv', sampleCsv(result));
  console.log(`Missing elevations: ${result.filter((s) => s.elevation_m === null).length}`);
} else {
  const rows = step === 'validate' ? validateMaster(root) : await generate();
  console.log(`Mountain points: ${rows.length}`);
  console.log(`Listed summits: ${rows.filter((r) => r.point_type === 'summit').length}`);
  console.log(`DEM estimates: ${rows.filter((r) => r.elevation_source === 'gsi-dem10b').length}`);
  console.log(`Missing elevations: ${rows.filter((r) => r.elevation_m === null).length}`);
}

async function generate() {
  const { records, master } = generateMaster(readCatalog(root), readSamples(root));
  await save('master.csv', master);
  return records;
}
