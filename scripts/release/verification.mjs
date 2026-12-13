import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util';
import { isAccessLoginRedirect } from './access-denial.mjs';

// Keep the required inventory independent of the handlers that actually run.
const required = {
  F1: 'Home and station search',
  F2: 'Station navigation and observation parity',
  F3: 'MCP tools and citations',
  A1: 'Agent onboarding',
  A2: 'HTML and Markdown negotiation',
  A3: 'Ranking, comparison and filters',
  A4: 'Invalid input and empty results',
  A5: 'Observation freshness and staging visibility',
};
const releasePath = '/.well-known/powdercrawl-release';
const releaseUserAgent = 'powdercrawl-release-verification/1.0';
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const commit = /^[a-f\d]{40}$/i;
const stagingHost = /^powdercrawl-staging\.([a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.workers\.dev)$/;

class Blocked extends Error {}

async function withinDeadline(work, signal) {
  signal.throwIfAborted();
  let cancel;
  const aborted = new Promise((_, reject) => {
    cancel = () => reject(new Blocked('Verification deadline exceeded.'));
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function configuration(env, gitSha) {
  const host = env.STAGING_HOSTNAME;
  if (!stagingHost.test(host ?? ''))
    throw new Blocked('Set STAGING_HOSTNAME to the workers.dev hostname of the deployed staging Worker.');
  const origin = 'https://' + host;
  if (env.POWDERCRAWL_URL !== origin && env.POWDERCRAWL_URL !== origin + '/')
    throw new Blocked('POWDERCRAWL_URL must match the configured HTTPS staging origin.');
  if (!env.CF_ACCESS_CLIENT_ID || !env.CF_ACCESS_CLIENT_SECRET)
    throw new Blocked('Set both CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET.');
  if (!uuid.test(env.EXPECTED_WORKER_VERSION ?? ''))
    throw new Blocked('Set EXPECTED_WORKER_VERSION to the version ID from the staging deploy.');
  if (!commit.test(env.EXPECTED_RELEASE_SHA ?? '') || env.EXPECTED_RELEASE_SHA !== gitSha)
    throw new Blocked('EXPECTED_RELEASE_SHA must match the full Git commit checked out for verification.');
  return origin;
}

function summary(report) {
  const { status, runId, elapsedMs, requests, gitSha, expectedVersion, release } = report;
  const before = release.before?.versionId ?? 'unknown';
  const after = release.after?.versionId ?? 'unknown';
  const lines = [
    '## Staging release verification',
    '',
    `**${status}** · ${runId} · ${elapsedMs} ms · ${requests.length} HTTP requests`,
    '',
    `Commit \`${gitSha}\`, expected Worker \`${expectedVersion}\`, initial \`${before}\`, final \`${after}\`.`,
    '',
    '| Case | Status | Assertions | Detail |',
    '| --- | --- | ---: | --- |',
  ];
  for (const test of Object.values(report.cases)) {
    const detail = (test.reason ?? required[test.id]).split('\n')[0].replaceAll('|', ' ').slice(0, 300);
    lines.push(`| ${test.id} | ${test.status} | ${test.assertions.length} | ${detail} |`);
  }
  if (report.error) lines.push('', report.error);
  lines.push('', 'See report.json for assertion values, observation times and individual HTTP exchanges.', '');
  return lines.join('\n');
}

function reportRedactor(env) {
  const credentials = [env.CF_ACCESS_CLIENT_SECRET, env.CF_ACCESS_CLIENT_ID].filter(Boolean);
  // A preview or sibling Worker's URL identifies the account hosting staging too.
  const domain = stagingHost.exec(env.STAGING_HOSTNAME?.toLowerCase())?.[1];
  const privateHost = domain && new RegExp(`(?<![a-z\\d-])(?:[a-z\\d-]+\\.)?${RegExp.escape(domain)}\\b`, 'gi');
  return (_, value) => {
    if (typeof value !== 'string') return value;
    let text = stripVTControlCharacters(value);
    for (const credential of credentials) text = text.replaceAll(credential, '[redacted]');
    if (privateHost) text = text.replace(privateHost, '<staging-host>');
    return text.slice(0, 1800);
  };
}

async function identify(ctx, report, phase, attempts, sleep) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const response = await ctx.request(releasePath, { cache: 'no-store' }, attempt);
    if (response.status === 200) {
      const identity = await response.json();
      if (
        !/\bno-store\b/i.test(response.headers.get('cache-control') ?? '') ||
        identity.environment !== 'staging' ||
        !uuid.test(identity.versionId)
      )
        throw new Error('Release endpoint must return uncached staging metadata with a Worker version ID.');
      report.release[phase] = { versionId: identity.versionId, at: new Date().toISOString(), attempt };
      if (identity.versionId === report.expectedVersion) return;
    } else {
      await response.body?.cancel();
      if (![404, 502, 503, 504].includes(response.status))
        throw new Error('Release endpoint returned HTTP ' + response.status);
    }
    if (attempt < attempts) await sleep(5000, undefined, { signal: ctx.signal });
  }
  throw new Error(
    'Release ' +
      phase +
      ' verification expected ' +
      report.expectedVersion +
      ', received ' +
      (report.release[phase]?.versionId ?? 'no Worker version ID') +
      '.',
  );
}

export async function runVerification({
  env = process.env,
  checks,
  outputDir,
  fetchImpl = fetch,
  gitSha = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  signal = AbortSignal.timeout(4 * 60_000),
  sleep = delay,
}) {
  const started = Date.now();
  const runId = env.GITHUB_RUN_ID ? env.GITHUB_RUN_ID + '-' + env.GITHUB_RUN_ATTEMPT : randomUUID();
  outputDir ??= resolve('.tmp/release-verification', runId);
  await mkdir(outputDir, { recursive: true });
  const report = {
    runId,
    environment: 'staging',
    target: 'https://<staging-host>',
    gitSha: null,
    actionsSha: env.GITHUB_SHA ?? null,
    expectedSha: env.EXPECTED_RELEASE_SHA ?? null,
    expectedVersion: env.EXPECTED_WORKER_VERSION ?? null,
    release: {},
    startedAt: new Date(started).toISOString(),
    endedAt: null,
    elapsedMs: 0,
    status: 'BLOCKED',
    requests: [],
    cases: Object.fromEntries(
      Object.keys(required).map((id) => [
        id,
        {
          id,
          status: 'BLOCKED',
          executed: false,
          reason: 'Not executed',
          assertions: [],
          evidence: [],
        },
      ]),
    ),
  };
  const scrub = reportRedactor(env);
  async function checkpoint() {
    report.elapsedMs = Date.now() - started;
    const json = JSON.stringify(report, scrub, 2);
    const safeReport = JSON.parse(json);
    for (const [name, contents] of [
      ['report.json', json + '\n'],
      ['summary.md', summary(safeReport)],
    ]) {
      const dest = join(outputDir, name);
      await writeFile(dest + '.tmp', contents);
      await rename(dest + '.tmp', dest);
    }
    return safeReport;
  }
  const close = [];
  let rateLimited = false;
  let current;
  let stage = 'release.access';
  await checkpoint();
  try {
    report.gitSha = gitSha();
    const origin = configuration(env, report.gitSha);
    const ctx = {
      origin,
      env,
      outputDir,
      signal,
      shared: {},
      onClose(fn) {
        close.push(fn);
      },
      blocked(reason) {
        throw new Blocked(reason);
      },
      check(label, expected, actual) {
        const ok = isDeepStrictEqual(expected, actual);
        current.assertions.push({ label, expected, actual, ok });
        if (!ok) throw new Error('Assertion failed: ' + label);
      },
      evidence(label, value) {
        current.evidence.push({ label, value });
      },
      async request(input, init = {}, attempt = 1) {
        signal.throwIfAborted();
        if (rateLimited) throw new Blocked('HTTP 429 was already received. Rerun after the rate limit resets.');
        const url = new URL(input, origin);
        if (url.origin !== origin || url.username || url.password)
          throw new Error('Request escaped the configured origin.');
        const headers = new Headers(init.headers);
        const anonymous = init.credentials === 'omit';
        if (!anonymous) {
          headers.set('CF-Access-Client-Id', env.CF_ACCESS_CLIENT_ID);
          headers.set('CF-Access-Client-Secret', env.CF_ACCESS_CLIENT_SECRET);
        }
        // The Worker logs this as the release-check client, which the AI budget alert leaves out.
        headers.set('User-Agent', releaseUserAgent);
        const entry = {
          case: stage,
          method: init.method ?? 'GET',
          path: url.pathname + url.search,
          attempt,
          startedAt: new Date().toISOString(),
          elapsedMs: 0,
          status: null,
          rayId: null,
        };
        if (url.pathname === '/mcp' && typeof init.body === 'string') {
          const rpc = JSON.parse(init.body);
          entry.rpcMethod = rpc.method;
          if (rpc.method === 'tools/call') entry.tool = rpc.params?.name;
        }
        report.requests.push(entry);
        const start = performance.now();
        try {
          const signals = [signal, AbortSignal.timeout(12_000)];
          if (init.signal) signals.push(init.signal);
          const response = await fetchImpl(url, {
            ...init,
            headers,
            redirect: 'manual',
            signal: AbortSignal.any(signals),
          });
          entry.status = response.status;
          entry.rayId = response.headers.get('cf-ray');
          if (response.status === 429) {
            rateLimited = true;
            entry.retryAfter = response.headers.get('retry-after');
          }
          if (
            !anonymous &&
            (response.status === 429 ||
              response.status === 401 ||
              response.status === 403 ||
              (response.status >= 300 &&
                response.status < 400 &&
                response.headers.get('location') &&
                new URL(response.headers.get('location'), url).origin !== origin))
          ) {
            await response.body?.cancel();
            throw new Blocked(
              'Staging request denied, redirected off-origin or rate limited (HTTP ' + response.status + ').',
            );
          }
          return response;
        } catch (error) {
          entry.error = error instanceof Blocked ? error.message : 'Network request failed or timed out';
          throw new Blocked(entry.error + ' at ' + url.pathname);
        } finally {
          entry.elapsedMs = Math.round(performance.now() - start);
        }
      },
    };
    // Probe without a token, cookies or redirects before sending credentials.
    report.release.access = {};
    for (const path of ['/', releasePath]) {
      const response = await ctx.request(path, { credentials: 'omit', headers: { Accept: 'text/html' } });
      await response.body?.cancel();
      report.release.access[path] = response.status;
      if (response.status === 429 || response.status >= 500)
        throw new Blocked(`Anonymous ${path} returned HTTP ${response.status}. Retry the Access check after recovery.`);
      if (!isAccessLoginRedirect(response))
        throw new Error(
          `Anonymous ${path} returned HTTP ${response.status}. Expected a Cloudflare Access login redirect.`,
        );
    }
    stage = 'release.before';
    await identify(ctx, report, 'before', 8, sleep);
    for (const [id, verify] of Object.entries(checks)) {
      signal.throwIfAborted();
      stage = id;
      current = report.cases[id];
      current.executed = true;
      const start = Date.now();
      try {
        await withinDeadline(() => verify(ctx), signal);
        if (!current.assertions.length || current.assertions.some((a) => !a.ok))
          throw new Error('Required case has missing or failed assertions.');
        current.status = 'PASS';
        delete current.reason;
      } catch (error) {
        current.status = error instanceof Blocked || signal.aborted ? 'BLOCKED' : 'FAIL';
        current.reason = error.message;
      }
      current.elapsedMs = Date.now() - start;
      await checkpoint();
    }
    stage = 'release.after';
    await identify(ctx, report, 'after', 1, sleep);
  } catch (error) {
    report.error = error.message;
    if (!(error instanceof Blocked) && !signal.aborted) report.status = 'FAIL';
  } finally {
    for (const cleanup of close.reverse()) {
      try {
        await withinDeadline(cleanup, AbortSignal.timeout(5000));
      } catch {
        report.error ??= 'Resource cleanup failed.';
      }
    }
    report.endedAt = new Date().toISOString();
  }
  const results = Object.values(report.cases);
  if (results.some((test) => test.status === 'FAIL')) report.status = 'FAIL';
  else if (!report.error && report.release.after && results.every((test) => test.executed && test.status === 'PASS'))
    report.status = 'PASS';
  return { report: await checkpoint(), outputDir };
}
