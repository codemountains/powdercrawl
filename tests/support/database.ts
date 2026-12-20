import type { TestContext } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { applyMigrations } from './migrations.mjs';

export async function database(t: TestContext, select?: (file: string) => boolean) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response() } }',
      d1Databases: ['DB'],
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  await applyMigrations(db, select);
  return db;
}

/**
 * A D1 binding whose statements a test fakes. Each session runs the same statements, and
 * `sessions` records what each one started from.
 */
export function fakeD1<Statements extends object>(statements: Statements, bookmark: string | null = null) {
  const sessions: string[] = [];
  const withSession = (start = 'first-unconstrained') => {
    sessions.push(start);
    return { ...statements, getBookmark: () => bookmark };
  };
  return { ...statements, sessions, withSession };
}
