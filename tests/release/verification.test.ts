import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { clientFamily } from '../../apps/worker/src/observability';
import { createWebApp } from '../../apps/worker/src/web';
import { runVerification } from '../../scripts/release/verification.mjs';

const env = {
  STAGING_HOSTNAME: 'powdercrawl-staging.test-account.workers.dev',
  POWDERCRAWL_URL: 'https://powdercrawl-staging.test-account.workers.dev',
  CF_ACCESS_CLIENT_ID: 'private-test-client',
  CF_ACCESS_CLIENT_SECRET: 'private-test-secret',
  EXPECTED_RELEASE_SHA: 'a'.repeat(40),
  EXPECTED_WORKER_VERSION: '12345678-1234-4000-8000-123456789abc',
};
const otherVersion = '87654321-1234-4000-8000-123456789abc';
const identity = (versionId = env.EXPECTED_WORKER_VERSION) =>
  Response.json({ environment: 'staging', versionId }, { headers: { 'cache-control': 'no-store' } });
const accessLogin = () =>
  Response.redirect('https://team.cloudflareaccess.com/cdn-cgi/access/login/' + env.STAGING_HOSTNAME);

async function harness(t: TestContext, overrides: Record<string, unknown>) {
  const outputDir = await mkdtemp(join(tmpdir(), 'release-verification-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const { report } = await runVerification({
    outputDir,
    env,
    gitSha: () => env.EXPECTED_RELEASE_SHA,
    sleep: async () => {},
    checks: {},
    ...overrides,
    fetchImpl(url, init) {
      if (!new Headers(init.headers).has('cf-access-client-secret')) {
        return (overrides.anonymousFetch as typeof fetch | undefined)?.(url, init) ?? accessLogin();
      }
      return ((overrides.fetchImpl as typeof fetch | undefined) ?? (() => identity()))(url, init);
    },
  });
  const json = await readFile(join(outputDir, 'report.json'), 'utf8');
  const summary = await readFile(join(outputDir, 'summary.md'), 'utf8');
  for (const privateValue of [env.CF_ACCESS_CLIENT_SECRET, env.CF_ACCESS_CLIENT_ID, env.STAGING_HOSTNAME]) {
    assert.ok(!json.includes(privateValue) && !summary.includes(privateValue));
  }
  for (const artifact of [json, summary]) assert.ok(!artifact.toLowerCase().includes('test-account.workers.dev'));
  const saved = JSON.parse(json);
  assert.equal(saved.status, report.status);
  assert.ok(summary.includes('**' + saved.status + '**'));
  assert.ok(saved.endedAt);
  return saved;
}

test('an omitted case, no assertions, failed checks and blocked dependencies cannot pass', async (t) => {
  const report = await harness(t, {
    checks: {
      F1(ctx) {
        ctx.check('missing asset', 200, 404);
      },
      F2(ctx) {
        ctx.blocked('No common hour');
      },
      F3() {},
      A1(ctx) {
        ctx.check('expected missing station', 404, 404);
      },
    },
  });
  assert.equal(report.status, 'FAIL');
  assert.equal(report.cases.F1.status, 'FAIL');
  assert.equal(report.cases.F2.status, 'BLOCKED');
  assert.equal(report.cases.F3.status, 'FAIL');
  assert.equal(report.cases.A1.status, 'PASS');
  assert.deepEqual([report.cases.A2.status, report.cases.A2.executed], ['BLOCKED', false]);
  assert.equal((await harness(t, {})).status, 'BLOCKED');
});

test('missing credentials, wrong checkout or unsafe targets block before the first request', async (t) => {
  for (const invalid of [
    { CF_ACCESS_CLIENT_SECRET: '' },
    { STAGING_HOSTNAME: '' },
    { POWDERCRAWL_URL: 'https://powdercrawl-staging.other-account.workers.dev' },
    ...[
      'example-waf-probe.powdercrawl.com',
      'powdercrawl-production.test-account.workers.dev',
      'preview-powdercrawl-staging.test-account.workers.dev',
      'powdercrawl-staging.test-account.workers.dev.example.com',
    ].map((host) => ({ STAGING_HOSTNAME: host, POWDERCRAWL_URL: 'https://' + host })),
    { EXPECTED_RELEASE_SHA: 'b'.repeat(40) },
    { EXPECTED_WORKER_VERSION: '' },
  ]) {
    const report = await harness(t, { env: { ...env, ...invalid } });
    assert.equal(report.status, 'BLOCKED');
    assert.equal(report.requests.length, 0);
    assert.equal(report.cases.F1.executed, false);
    assert.ok(report.error);
  }
});

test('both protected endpoints must redirect anonymous reads to the Access login before credentialed checks', async (t) => {
  for (const exposed of ['/', '/.well-known/powdercrawl-release']) {
    for (const response of [
      Response.json({}),
      new Response(null, { status: 401 }),
      new Response(null, { status: 403 }),
      Response.redirect('https://external.example/cdn-cgi/access/login/app'),
      Response.redirect('https://team.cloudflareaccess.com/unrelated'),
    ]) {
      const report = await harness(t, {
        anonymousFetch(url, init) {
          assert.equal(init.redirect, 'manual');
          assert.ok(!new Headers(init.headers).has('cf-access-client-id'));
          return url.pathname === exposed ? response : accessLogin();
        },
      });
      assert.equal(report.status, 'FAIL');
      assert.match(report.error, /Cloudflare Access login/);
      assert.equal(report.release.access[exposed], response.status);
      assert.ok(report.requests.every((r) => r.case === 'release.access'));
    }
  }
});

test('a rate limit or server error blocks the anonymous probe and reports where to retry', async (t) => {
  const path = '/.well-known/powdercrawl-release';
  for (const status of [429, 503]) {
    const report = await harness(t, {
      anonymousFetch(url) {
        return url.pathname === path ? new Response(null, { status }) : accessLogin();
      },
    });
    assert.equal(report.status, 'BLOCKED');
    assert.ok(report.error.includes(path));
    assert.ok(report.error.includes('HTTP ' + status));
    assert.match(report.error, /retry/i);
    assert.deepEqual(report.release.access, { '/': 302, [path]: status });
    assert.deepEqual(
      report.requests.map((entry) => entry.path),
      ['/', path],
    );
  }
});

test('a stale rollout times out, and a version switch after propagation fails the run', async (t) => {
  const stale = await harness(t, { fetchImpl: () => identity(otherVersion) });
  assert.equal(stale.status, 'FAIL');
  assert.equal(stale.requests.filter((r) => r.case === 'release.before').length, 8);
  assert.equal(stale.cases.F3.executed, false);
  const sequence = [otherVersion, env.EXPECTED_WORKER_VERSION, otherVersion];
  const changed = await harness(t, { fetchImpl: () => identity(sequence.shift()) });
  assert.equal(changed.status, 'FAIL');
  assert.equal(changed.release.before.attempt, 2);
  assert.equal(changed.release.after.versionId, otherVersion);
});

test('a credentialed request stops at redirects and rejects any other origin', async (t) => {
  const visited = [];
  const report = await harness(t, {
    fetchImpl(url, init) {
      visited.push(url.href);
      assert.equal(url.origin, env.POWDERCRAWL_URL);
      assert.equal(init.redirect, 'manual');
      assert.equal(init.headers.get('cf-access-client-secret'), env.CF_ACCESS_CLIENT_SECRET);
      assert.equal(clientFamily(init.headers.get('user-agent')), 'release-check');
      return url.pathname === '/redirect' ? Response.redirect('https://external.example/') : identity();
    },
    checks: {
      F1: (ctx) => ctx.request('/redirect'),
      F2: (ctx) => ctx.request('https://external.example/'),
      F3(ctx) {
        ctx.check('diagnostic text is scrubbed on disk', '', env.CF_ACCESS_CLIENT_SECRET + env.POWDERCRAWL_URL);
      },
    },
  });
  assert.equal(visited.length, 3);
  assert.equal(report.cases.F1.status, 'BLOCKED');
  assert.equal(report.cases.F2.status, 'FAIL');
});

test('public evidence conceals the staging account in preview URLs and omits the origin fingerprint', async (t) => {
  const report = await harness(t, {
    checks: {
      F1(ctx) {
        ctx.evidence('origin', env.POWDERCRAWL_URL.toUpperCase());
        throw new Error('Redirect from https://preview.TeSt-Account.workers.dev/path to https://other.workers.dev/');
      },
    },
  });
  assert.ok(!('originSha256' in report));
  assert.equal(report.cases.F1.evidence[0].value, 'HTTPS://<staging-host>');
  assert.equal(report.cases.F1.reason, 'Redirect from https://<staging-host>/path to https://other.workers.dev/');
});

test('an interrupted case keeps prior results and accounts for all pending cases', async (t) => {
  const controller = new AbortController();
  const report = await harness(t, {
    signal: controller.signal,
    checks: {
      F1(ctx) {
        ctx.check('complete', true, true);
      },
      F2() {
        controller.abort();
        return new Promise(() => {});
      },
      F3() {
        throw new Error('should never run');
      },
    },
  });
  assert.equal(report.status, 'BLOCKED');
  assert.equal(report.cases.F1.status, 'PASS');
  assert.equal(report.cases.F2.status, 'BLOCKED');
  assert.equal(report.cases.F3.executed, false);
  assert.equal(Object.keys(report.cases).length, 8);
});

test('only staging serves uncached release metadata and a missing binding fails closed', async () => {
  const app = createWebApp();
  for (const [noindex, versionId, status] of [
    [true, env.EXPECTED_WORKER_VERSION, 200],
    [true, undefined, 503],
    [false, env.EXPECTED_WORKER_VERSION, 404],
  ] as const) {
    const response = await app.request(
      'https://powder.example/.well-known/powdercrawl-release',
      {},
      {
        NOINDEX: noindex,
        WORKER_VERSION: versionId && { id: versionId },
      },
    );
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    if (status === 200) assert.deepEqual(await response.json(), { environment: 'staging', versionId });
  }
});
