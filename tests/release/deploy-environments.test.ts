import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { searchPlaces } from '@powdercrawl/snow-data/query';
import { unstable_readConfig as readConfig } from 'wrangler';

test('tracked files use only fixture account names in literal staging hostnames', () => {
  const paths = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const privateHost = /powdercrawl-staging\.(?!(?:example|other-account|test-account)\.)[a-z0-9-]+\.workers\.dev\b/i;
  // Report only paths so a private hostname never appears in the failure output.
  const files = paths.filter((path) => existsSync(path) && privateHost.test(readFileSync(path, 'utf8')));
  assert.deepEqual(files, []);
});

for (const [file, remoteCommand] of [
  ['deploy-workers.yml', 'npx wrangler deploy'],
  ['backfill.yml', 'node --import tsx scripts/backfill/run.mjs'],
  ['viirs.yml', 'node scripts/viirs/publish.mjs prepare'],
]) {
  test(`${file} masks the staging account before using remote resources`, () => {
    const workflow = readFileSync(new URL('../../.github/workflows/' + file, import.meta.url), 'utf8');
    assert.ok(workflow.includes('secrets.STAGING_HOSTNAME'));
    assert.ok(!workflow.includes('vars.STAGING_HOSTNAME'));
    const mask = workflow.indexOf('bash scripts/release/mask-staging-hostname.sh');
    assert.ok(mask >= 0 && workflow.indexOf(remoteCommand) > mask);
  });
}

for (const [env, worker, requests, reads] of [
  ['', 'powdercrawl-staging', '843072', '843074'],
  ['production', 'powdercrawl-production', '843071', '843073'],
]) {
  test(`Wrangler resolves the deployment resources for ${worker}`, () => {
    const config = readConfig({ config: 'wrangler.jsonc', env });
    assert.equal(config.name, worker);
    assert.deepEqual(config.d1_databases, [{ binding: 'DB', database_name: worker }]);
    assert.deepEqual(config.r2_buckets, [{ binding: 'RAW', bucket_name: `${worker}-raw` }]);
    assert.deepEqual(Object.fromEntries(config.ratelimits.map((limit) => [limit.name, limit.namespace_id])), {
      REQUEST_LIMIT: requests,
      READ_LIMIT: reads,
      FORECAST_LIMIT: env ? '843075' : '843076',
      SNOW_TILE_LIMIT: env ? '843077' : '843078',
      WEATHER_MAP_LIMIT: env ? '843079' : '843080',
    });
    assert.ok(['shadow', 'enforce'].includes(String(config.vars.READ_LIMIT_MODE)), 'READ_LIMIT_MODE');
    assert.equal(config.vars.FORECAST_ENABLED, 'true');
    assert.equal(config.vars.FORECAST_BUDGET, env || 'staging');
    assert.equal(config.vars.AVALANCHE_WEB_ENABLED, 'false');
    assert.equal(config.vars.AVALANCHE_APP_ENABLED, 'false');
    const regions = String(config.vars.AVALANCHE_REGION_CODES).split(',');
    assert.ok(regions.every((code) => /^[a-z0-9_-]+$/.test(code)));
    assert.equal(new Set(regions).size, regions.length);
    const resorts = String(config.vars.AVALANCHE_RESORT_IDS).split(',');
    assert.equal(new Set(resorts).size, resorts.length);
    for (const placeId of resorts) {
      assert.equal(searchPlaces('ja', { placeId }).place?.kind, 'ski_resort', placeId);
    }
    assert.deepEqual(config.kv_namespaces, [{ binding: 'FORECAST_CACHE' }]);
    const heartbeat = readConfig({ config: 'apps/heartbeat/wrangler.jsonc', env });
    assert.equal(heartbeat.name, worker.replace('powdercrawl-', 'powdercrawl-heartbeat-'));
    assert.deepEqual(heartbeat.kv_namespaces, [{ binding: 'AVALANCHE_CACHE' }]);
    assert.deepEqual(config.services, [{ binding: 'HEARTBEAT', service: heartbeat.name }]);
    assert.equal(heartbeat.observability?.traces?.enabled, false);
    assert.equal(heartbeat.workers_dev, false);
    for (const key of ['CHATGPT_URL', 'CLAUDE_URL', 'MUSE_URL_JA', 'MUSE_URL_EN']) {
      assert.equal(config.vars[key], '', `${key} should be empty by default`);
    }
  });
}

test('production inherits the staging Cron triggers', () => {
  const staging = readConfig({ config: 'wrangler.jsonc', env: '' });
  const production = readConfig({ config: 'wrangler.jsonc', env: 'production' });
  assert.ok(staging.triggers.crons.length > 0);
  assert.deepEqual(production.triggers.crons, staging.triggers.crons);
});
