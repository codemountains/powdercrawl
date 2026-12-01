import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

test('installing the schema keeps the old policies live and retries preserve the original announcement day', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const migration = await readFile(new URL('../../migrations/0008_policy_publications.sql', import.meta.url), 'utf8')
  const publish = await readFile(new URL('../../scripts/release/publish-policies.sql', import.meta.url), 'utf8')
  db.exec(migration)
  const publication = db.prepare('SELECT announced_on FROM policy_publications WHERE revision = 2')
  assert.equal(publication.get(), undefined)

  const jstDay = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
  const before = jstDay()
  db.exec(publish)
  assert.ok([before, jstDay()].includes(String(publication.get()?.announced_on)))

  db.prepare('UPDATE policy_publications SET announced_on = ? WHERE revision = 2').run('2000-12-28')
  db.exec(publish)
  assert.equal(publication.get()?.announced_on, '2000-12-28')
})
