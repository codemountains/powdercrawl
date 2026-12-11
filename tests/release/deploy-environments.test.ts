import assert from 'node:assert/strict';
import test from 'node:test';
import { unstable_readConfig as readConfig } from 'wrangler';

for (const [env, worker, namespace] of [
  ['', 'powdercrawl-staging', '843072'],
  ['production', 'powdercrawl-production', '843071'],
]) {
  test(`Wrangler resolves the deployment resources for ${worker}`, () => {
    const config = readConfig({ config: 'wrangler.jsonc', env });
    assert.equal(config.name, worker);
    assert.deepEqual(config.d1_databases, [{ binding: 'DB', database_name: worker }]);
    assert.deepEqual(config.r2_buckets, [{ binding: 'RAW', bucket_name: `${worker}-raw` }]);
    assert.equal(config.ratelimits.find((limit) => limit.name === 'REQUEST_LIMIT')?.namespace_id, namespace);
    const heartbeat = readConfig({ config: 'apps/heartbeat/wrangler.jsonc', env });
    assert.equal(heartbeat.name, worker.replace('powdercrawl-', 'powdercrawl-heartbeat-'));
    assert.deepEqual(config.services, [{ binding: 'HEARTBEAT', service: heartbeat.name }]);
    // Traces record the full URL of every outbound fetch, and only the heartbeat Worker holds the monitor URL.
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
