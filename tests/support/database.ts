import type { TestContext } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { applyMigrations } from './migrations.mjs';

// A local D1 database with every migration applied, disposed of when the test ends.
export async function database(t: TestContext) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response() } }',
      d1Databases: ['DB'],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  await applyMigrations(db);
  return db;
}
