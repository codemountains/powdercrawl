import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { unstable_readConfig as readConfig } from 'wrangler';
import { openRemotePlatform } from '../../scripts/backfill/platform.mjs';

const originalEnv = process.env;
const databaseId = 'cf490810-a299-4044-a4be-f103f0f429cc';
before(() => {
  process.env = {
    ...originalEnv,
    CLOUDFLARE_ENV: 'production',
    CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
    CLOUDFLARE_API_TOKEN: 'test',
  };
});
after(() => {
  process.env = originalEnv;
});

for (const environment of ['staging', 'production']) {
  test(`manual collection only connects to ${environment}'s D1 and R2`, async () => {
    const name = `powdercrawl-${environment}`;
    let path = '';
    let closed = false;
    const platform = await openRemotePlatform(environment, {
      list: async (env: string) => {
        assert.equal(env, environment === 'staging' ? '' : 'production');
        return [
          { name: `${name}-other`, uuid: 'wrong' },
          { name, uuid: databaseId },
        ];
      },
      connect: async (options: {
        configPath: string;
        environment: string;
        remoteBindings: boolean;
        persist: boolean;
      }) => {
        path = options.configPath;
        assert.equal(options.environment, '');
        assert.equal(options.remoteBindings, true);
        assert.equal(options.persist, false);
        const config = readConfig({ config: path, env: options.environment });
        assert.equal(config.name, name);
        assert.deepEqual(config.d1_databases, [
          { binding: 'DB', database_name: name, database_id: databaseId, remote: true },
        ]);
        assert.deepEqual(config.r2_buckets, [{ binding: 'RAW', bucket_name: `${name}-raw`, remote: true }]);
        assert.deepEqual(config.vars, { RAW_WRITES_ENABLED: 'true' });
        assert.equal(config.triggers.crons?.length ?? 0, 0);
        return {
          env: config.vars,
          dispose: async () => {
            closed = true;
          },
        };
      },
    });
    assert.equal(platform.env.RAW_WRITES_ENABLED, 'true');
    await platform.dispose();
    assert.equal(closed, true);
    await assert.rejects(access(path), { code: 'ENOENT' });
  });
}

test('rejects an unknown environment, disabled raw writes or an unverified D1 binding before connecting', async () => {
  const unexpected = () => assert.fail('unexpected remote call');
  await assert.rejects(openRemotePlatform('invalid', { read: unexpected }), /staging or production/);
  await assert.rejects(
    openRemotePlatform('staging', {
      read: () => ({ vars: { RAW_WRITES_ENABLED: 'false' } }),
      list: unexpected,
    }),
    /suspended/,
  );
  for (const databases of [[], [{ name: 'powdercrawl-staging', uuid: 'invalid' }]]) {
    await assert.rejects(
      openRemotePlatform('staging', { list: async () => databases, connect: unexpected }),
      /verify the D1/,
    );
  }
});
