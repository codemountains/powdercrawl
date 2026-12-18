import { readdir, readFile } from 'node:fs/promises';
import { unstable_splitSqlQuery as splitSql } from 'wrangler';

const directory = new URL('../../migrations/', import.meta.url);

/** Applies the migrations whose file names pass select, in order. */
export async function applyMigrations(db, select = () => true) {
  const files = (await readdir(directory)).filter((name) => name.endsWith('.sql') && select(name)).sort();
  for (const file of files) {
    const sql = await readFile(new URL(file, directory), 'utf8');
    await db.batch(splitSql(sql).map((statement) => db.prepare(statement)));
  }
}
