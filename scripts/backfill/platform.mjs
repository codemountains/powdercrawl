import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getPlatformProxy, unstable_readConfig as readConfig } from 'wrangler';

const root = fileURLToPath(new URL('../../', import.meta.url));
const configuration = join(root, 'wrangler.jsonc');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function listDatabases(wranglerEnv) {
  const { stdout } = await promisify(execFile)(
    join(root, 'node_modules/.bin/wrangler'),
    ['d1', 'list', '--json', '--config', configuration, '--env', wranglerEnv],
    { cwd: root, maxBuffer: 32 * 1024 * 1024 },
  );
  return JSON.parse(stdout);
}

export async function openRemotePlatform(
  environment,
  { read = readConfig, list = listDatabases, connect = getPlatformProxy } = {},
) {
  if (environment !== 'staging' && environment !== 'production') {
    throw new Error('Choose the staging or production environment.');
  }
  // An explicit empty string selects the top-level staging config even if CLOUDFLARE_ENV is set.
  const wranglerEnv = environment === 'production' ? 'production' : '';
  const config = read({ config: configuration, env: wranglerEnv });
  const rawWrites = config.vars.RAW_WRITES_ENABLED;
  if (rawWrites === 'false') throw new Error('R2 operations suspended by RAW_WRITES_ENABLED');
  const database = config.d1_databases.find((item) => item.binding === 'DB');
  const bucket = config.r2_buckets.find((item) => item.binding === 'RAW');
  if (!database?.database_name || !bucket?.bucket_name) {
    throw new Error(`Missing DB or RAW binding for ${environment}.`);
  }
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!account || !process.env.CLOUDFLARE_API_TOKEN) {
    throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN for the selected environment.');
  }
  const matches = (await list(wranglerEnv)).filter((item) => item.name === database.database_name);
  if (
    matches.length !== 1 ||
    !uuid.test(matches[0].uuid) ||
    (database.database_id && database.database_id !== matches[0].uuid)
  ) {
    throw new Error(`Could not verify the D1 database ${database.database_name} in the selected account.`);
  }

  const tempRoot = join(root, '.tmp');
  await mkdir(tempRoot, { recursive: true });
  const temp = await mkdtemp(join(tempRoot, 'backfill-'));
  const cleanup = () => rm(temp, { recursive: true, force: true });
  try {
    const configPath = join(temp, 'wrangler.json');
    await writeFile(
      configPath,
      JSON.stringify({
        name: config.name,
        account_id: account,
        compatibility_date: config.compatibility_date,
        vars: { RAW_WRITES_ENABLED: rawWrites },
        d1_databases: [
          { binding: 'DB', database_name: database.database_name, database_id: matches[0].uuid, remote: true },
        ],
        r2_buckets: [{ binding: 'RAW', bucket_name: bucket.bucket_name, remote: true }],
      }),
    );
    const platform = await connect({ configPath, environment: '', remoteBindings: true, persist: false, envFiles: [] });
    return {
      env: platform.env,
      async dispose() {
        try {
          await platform.dispose();
        } finally {
          await cleanup();
        }
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
