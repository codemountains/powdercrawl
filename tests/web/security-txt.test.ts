import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebApp } from '../../apps/worker/src/web';
import { securityTxt } from '../../scripts/build/security-txt.mjs';

const app = createWebApp();
const page = async (path: string) =>
  (await app.request('https://powdercrawl.com' + path, { headers: { accept: 'text/html' } }, { DB: {} })).text();

test('security.txt names the site contact, GitHub reporting and the terms, and expires within a year', async () => {
  const now = new Date('2026-12-16T09:30:00Z');
  const text = securityTxt(now);
  const fields = text
    .trimEnd()
    .split('\n')
    .map((line) => line.split(/: (.*)/s).slice(0, 2));
  assert.deepEqual(
    fields.map(([name]) => name),
    ['Contact', 'Contact', 'Expires', 'Preferred-Languages', 'Canonical', 'Policy'],
  );
  const value = (name: string) => fields.filter(([n]) => n === name).map(([, v]) => v);

  const [email, github] = value('Contact');
  assert.ok((await page('/privacy')).includes(`href="${email}"`), 'the privacy page names the same address');
  assert.equal(github, 'https://github.com/codemountains/powdercrawl/security/advisories/new');

  const [expires] = value('Expires');
  assert.equal(expires, '2027-12-15T00:00:00Z');
  const days = (Date.parse(expires) - now.getTime()) / 86_400_000;
  assert.ok(days > 300 && days < 365, 'RFC 9116 recommends an expiry under a year');

  assert.deepEqual(value('Canonical'), ['https://powdercrawl.com/.well-known/security.txt']);
  const [policy] = value('Policy');
  const anchor = new URL(policy).hash.slice(1);
  assert.match(await page(new URL(policy).pathname), new RegExp(`id="${anchor}"`));
  assert.ok(text.endsWith('\n'));
});
