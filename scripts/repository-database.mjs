import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Both the search index and weekly comparison use the same state as a fresh D1 deployment.
export function openRepositoryDatabase(directory) {
  const migrations = readdirSync(directory)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const db = new DatabaseSync(':memory:');
  try {
    for (const file of migrations) db.exec(readFileSync(join(directory, file), 'utf8'));
    return { db, migrations };
  } catch (error) {
    db.close();
    throw error;
  }
}
