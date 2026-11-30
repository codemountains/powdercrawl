import assert from 'node:assert/strict';
import test from 'node:test';
import { unstable_readConfig as readConfig } from 'wrangler';

const crons = [
  '0,5,10,55 * * * *',
  '7,20,27,30,40,47,50,54 * * * *',
  '15,25,35,45 0-3,20-23 * * *',
  '17 18 * * *',
  '32 18 * * SUN',
];

for (const [env, worker, namespace] of [
  ['staging', 'powdercrawl-staging', '843072'],
  ['production', 'powdercrawl', '843071'],
]) {
  test(`Wrangler resolves the ${env} deployment resources and schedules`, () => {
    const config = readConfig({ config: 'wrangler.jsonc', env });
    assert.equal(config.name, worker);
    assert.deepEqual(config.d1_databases, [{ binding: 'DB', database_name: worker }]);
    assert.deepEqual(config.r2_buckets, [{ binding: 'RAW', bucket_name: `${worker}-raw` }]);
    assert.deepEqual(config.ratelimits, [
      { name: 'REQUEST_LIMIT', namespace_id: namespace, simple: { limit: 120, period: 60 } },
    ]);
    assert.equal(config.version_metadata?.binding, 'WORKER_VERSION');
    assert.equal(config.vars.RAW_WRITES_ENABLED, 'true');
    assert.equal(config.assets?.directory, './apps/worker/public');
    assert.deepEqual(config.triggers.crons?.toSorted(), crons.toSorted());
  });
}
