import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const entry = 'apps/worker/src/index.ts';

test('Web pages and Cron triggers load the MCP SDK only through the lazy /mcp import', async () => {
  const { metafile } = await build({
    absWorkingDir: fileURLToPath(new URL('../..', import.meta.url)),
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    external: ['cloudflare:*', 'node:*'],
    logLevel: 'silent',
  });
  const sdk = (path: string) => path.includes('/@modelcontextprotocol/');
  assert.ok(Object.keys(metafile.inputs).some(sdk), 'the bundle reaches the SDK');

  const loaded = new Set([entry]);
  for (const path of loaded) {
    for (const { path: next, kind } of metafile.inputs[path]?.imports ?? []) {
      if (kind !== 'dynamic-import') loaded.add(next);
    }
  }
  assert.deepEqual([...loaded].filter(sdk), []);
});
