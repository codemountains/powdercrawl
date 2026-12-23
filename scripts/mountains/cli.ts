import { parseArgs } from 'node:util';
import { updateMaster, validateMaster } from './master.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { write: { type: 'boolean' } } });
const [step] = positionals;
if (positionals.length !== 1 || (step !== 'update' && (step !== 'validate' || values.write))) {
  throw Error('Usage: npm run mountains -- validate | update [--write]');
}

const root = 'data/mountains';
const rows =
  step === 'validate' ? validateMaster(root) : await updateMaster(root, values.write ? root : '.tmp/mountains');
console.log(`Mountain points: ${rows.length}`);
console.log(`Listed summits: ${rows.filter((r) => r.point_type === 'summit').length}`);
console.log(`DEM estimates: ${rows.filter((r) => r.elevation_source === 'gsi-dem10b').length}`);
console.log(`Missing elevations: ${rows.filter((r) => r.elevation_m === null).length}`);
