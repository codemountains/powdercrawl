import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyProduction } from '../../scripts/release/verify-production.mjs';

test('production smoke requires the public homepage and a successful JSON-RPC ping', async () => {
  const success = () => Response.json({ jsonrpc: '2.0', id: 1, result: {} });
  for (const [html, ping, error] of [
    [200, success, null],
    [503, success, /homepage.*HTTP 503/],
    [
      200,
      () => new Response('<html>Limited</html>', { status: 429, headers: { 'Content-Type': 'text/html' } }),
      /MCP ping.*HTTP 429.*text\/html/,
    ],
    [200, () => new Response(null, { status: 502 }), /MCP ping.*HTTP 502/],
    [
      200,
      () => new Response(null, { headers: { 'Content-Type': 'application/json' } }),
      /MCP ping.*HTTP 200.*JSON-RPC/,
    ],
    [200, () => Response.json({ jsonrpc: '2.0', id: 1, error: {} }), /MCP ping.*JSON-RPC/],
    [200, () => Response.json({ jsonrpc: '2.0', id: 7, result: {} }), /MCP ping.*JSON-RPC/],
  ] as const) {
    const paths: string[] = [];
    const verify = () =>
      verifyProduction(async (target, init) => {
        const url = new URL(target);
        assert.equal(url.origin, 'https://powdercrawl.com');
        paths.push(url.pathname);
        assert.equal(init.redirect, 'error');
        if (url.pathname === '/') return new Response(null, { status: html, headers: { 'Content-Type': 'text/html' } });
        assert.equal(init.method, 'POST');
        assert.equal(JSON.parse(init.body).method, 'ping');
        return ping();
      });
    if (error) await assert.rejects(verify, error);
    else await verify();
    assert.deepEqual(paths, html === 200 ? ['/', '/mcp'] : ['/']);
  }
});

test('Grafana applies its saved plan only on a successful diff; errors fail the job', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'grafana-plan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, 'terraform'),
    [
      '#!/bin/sh',
      'echo "$*" >> "$RUNNER_TEMP/calls"',
      'case "$1" in plan) exit "$PLAN_STATUS";; apply) exit "$APPLY_STATUS";; *) exit 99;; esac',
    ].join('\n'),
    { mode: 0o700 },
  );
  for (const [operation, plan, apply, applied, expected] of [
    ['apply', 0, 0, false, 0],
    ['plan', 2, 0, false, 0],
    ['apply', 2, 0, true, 0],
    ['apply', 1, 0, false, 1],
    ['apply', 2, 1, true, 1],
  ] as const) {
    writeFileSync(join(dir, 'calls'), '');
    const result = spawnSync('bash', ['scripts/release/grafana-plan.sh'], {
      env: {
        PATH: dir + ':' + process.env.PATH,
        RUNNER_TEMP: dir,
        GITHUB_STEP_SUMMARY: join(dir, 'summary'),
        OPERATION: operation,
        PLAN_STATUS: String(plan),
        APPLY_STATUS: String(apply),
      },
    });
    assert.equal(result.status, expected, result.stderr.toString());
    const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
    assert.deepEqual(calls, [
      'plan -lock-timeout=5m -detailed-exitcode -out=' + dir + '/grafana.tfplan',
      ...(applied ? ['apply -lock-timeout=5m ' + dir + '/grafana.tfplan'] : []),
    ]);
  }
});

test('a deployment retry requires the current main SHA and a successful lookup', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'release-ref-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'gh'), '#!/bin/sh\necho "$MAIN_SHA"\nexit "$API_STATUS"\n', { mode: 0o700 });
  for (const [main, apiStatus, allowed] of [
    ['a', 0, true],
    ['b', 0, false],
    ['a', 1, false],
  ] as const) {
    const result = spawnSync('bash', ['scripts/release/check-rerun-sha.sh'], {
      env: {
        PATH: dir + ':' + process.env.PATH,
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_SHA: 'a',
        MAIN_SHA: main,
        API_STATUS: String(apiStatus),
      },
    });
    assert.equal(result.status === 0, allowed);
  }
});
