import assert from 'node:assert/strict';
import test from 'node:test';
import type { Env } from '../../apps/worker/src/env';
import worker from '../../apps/worker/src/index';
import { createWebApp } from '../../apps/worker/src/web';
import { database } from '../support/database';

const app = createWebApp();
const origin = 'https://powder.example';
const get = (path: string, headers: Record<string, string> = {}) => app.request(origin + path, { headers }, { DB: {} });
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const allow = { limit: async () => ({ success: true }) };
const deny = { limit: async () => ({ success: false }) };

test('error pages share the data page layout and state the status as facts', async () => {
  for (const [path, status, title, statusText] of [
    ['/unknown-page', 404, 'ページが見つかりません', '404 Not Found'],
    ['/en/stations/48141/hourly?hours=337', 400, 'Invalid query', '400 Bad Request'],
  ] as const) {
    const response = await get(path);
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, follow');
    const html = await response.text();
    assert.match(html, /<div class="wrap data-page guide-page"><h1>/);
    assert.ok(html.includes('<h1>' + title + '</h1>'), path);
    assert.match(html, /<dl class="data-facts">/);
    assert.ok(html.includes('<dd>' + statusText + '</dd>'), path);
    assert.doesNotMatch(html, /指標の見方|Reading the figures/);
    assert.ok(html.includes(origin + '/agent-onboarding/SKILL.md'), path);
    assert.match(html, /\/docs\/mcp"/);
  }
});

test('a rejected query names the reason, and an unknown station names the place to look', async (t) => {
  const invalid = await (await get('/en/stations/nearby.md?latitude=91&longitude=138')).text();
  assert.equal(invalid.split('\n')[0], '# Invalid query');
  assert.match(invalid, /^- HTTP status: 400 Bad Request$/m);
  assert.match(invalid, /^- Detail: Invalid coordinates$/m);

  const db = await database(t);
  const response = await app.request(origin + '/en/stations/00000.md', {}, { DB: db });
  assert.equal(response.status, 404);
  const missing = await response.text();
  assert.equal(missing.split('\n')[0], '# Page not found');
  assert.match(missing, /No page exists for this station number or area/);
  assert.match(missing, /\[Station directory\]\(https:\/\/powder\.example\/en\/stations\)/);

  // Mountains are listed by prefecture, not by region.
  const region = await get('/en/mountains/tohoku.md');
  assert.equal(region.status, 404);
  assert.match(await region.text(), /\[Choose a prefecture\]\(https:\/\/powder\.example\/en\/mountains\)/);
});

test('a client that accepts neither HTML nor Markdown gets the 406 page in Markdown', async () => {
  const response = await get('/docs', { accept: 'application/json' });
  assert.equal(response.status, 406);
  assert.equal(response.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.match(await response.text(), /^# この形式では返せません\n/);
});

test('a website request over its budget gets the 429 page without reading data', async () => {
  const env = { DB: {}, REQUEST_LIMIT: deny, READ_LIMIT: allow } as unknown as Env;
  const headers = { 'CF-Connecting-IP': '203.0.113.77' };
  const html = await worker.fetch(new Request(origin + '/en/stations/48141', { headers }), env, ctx);
  assert.equal(html.status, 429);
  assert.equal(html.headers.get('retry-after'), '60');
  assert.equal(html.headers.get('cache-control'), 'no-store');
  const body = await html.text();
  assert.ok(body.includes('<h1>Too many requests</h1>'));
  assert.ok(body.includes('<dd>60 seconds</dd>'));

  const markdown = await worker.fetch(new Request(origin + '/stations/48141.md', { headers }), env, ctx);
  assert.match(await markdown.text(), /^- Retry-After: 60 秒$/m);

  const mcp = await worker.fetch(new Request(origin + '/mcp', { method: 'POST', headers }), env, ctx);
  assert.equal(mcp.status, 429);
  assert.equal(mcp.headers.get('content-type'), 'application/json');
});
