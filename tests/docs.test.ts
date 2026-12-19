import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dailyHistoryLimitDays, maxResultLimit } from '@powdercrawl/snow-data/query';
import { historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import type { Env } from '../apps/worker/src/env';
import worker from '../apps/worker/src/index';

// Documentation rules that would otherwise be prose in AGENTS.md. Markdown restates as little of
// the code as possible; where it must (the README is the public front page), these tests keep it true.

const root = fileURLToPath(new URL('../', import.meta.url));
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const markdownFiles = git('ls-files', '--cached', '--others', '--exclude-standard', '*.md')
  .split('\n')
  .filter((path) => path && existsSync(join(root, path)));
const read = (path: string) => readFileSync(join(root, path), 'utf8');

// Markdown with fenced code blocks blanked out, keeping line numbers.
function prose(markdown: string) {
  return markdown.replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[ \t]*$/gm, (block) => block.replace(/[^\n]/g, ''));
}

function lineOf(text: string, index: number) {
  return text.slice(0, index).split('\n').length;
}

// GitHub's heading anchors: lowercase, punctuation removed, spaces to hyphens, duplicates numbered.
function anchors(markdown: string) {
  const seen = new Map<string, number>();
  const result = new Set<string>();
  for (const [, heading] of prose(markdown).matchAll(/^#{1,6}[ \t]+(.+?)[ \t#]*$/gm)) {
    const base = heading
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M} _-]/gu, '')
      .replace(/ /g, '-');
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    result.add(count ? `${base}-${count}` : base);
  }
  return result;
}

function relativeLinks(path: string) {
  const text = prose(read(path));
  const links = [
    ...[...text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => ({ target: match[1], index: match.index })),
    ...[...text.matchAll(/\b(?:href|src)="([^"]+)"/g)].map((match) => ({ target: match[1], index: match.index })),
  ];
  return links
    .filter(({ target }) => !/^[a-z][a-z0-9+.-]*:/i.test(target))
    .map(({ target, index }) => {
      const [file, hash] = target.split('#');
      return {
        line: lineOf(text, index),
        target,
        resolved: file ? normalize(join(dirname(path), decodeURIComponent(file))).replace(/\/$/, '') : path,
        hash,
      };
    });
}

test('relative links and heading anchors in Markdown resolve', () => {
  const broken: string[] = [];
  for (const path of markdownFiles) {
    for (const { line, target, resolved, hash } of relativeLinks(path)) {
      if (!existsSync(join(root, resolved))) broken.push(`${path}:${line} ${target} (missing file)`);
      else if (hash !== undefined && (!resolved.endsWith('.md') || !anchors(read(resolved)).has(hash))) {
        broken.push(`${path}:${line} ${target} (missing heading)`);
      }
    }
  }
  assert.deepEqual(broken, []);
});

test('the README links to every document in docs/', () => {
  const linked = new Set(relativeLinks('README.md').map(({ resolved }) => resolved));
  const documents = markdownFiles.filter((path) => /^docs\/[^/]+\.md$/.test(path));
  assert.deepEqual(
    documents.filter((path) => !linked.has(path)),
    [],
  );
});

test('repository paths quoted in documentation exist or are generated', () => {
  const topLevel = new Set(
    git('ls-files')
      .split('\n')
      .map((path) => path.split('/')[0]),
  );
  const missing: string[] = [];
  for (const path of markdownFiles) {
    const text = prose(read(path));
    for (const match of text.matchAll(/`([\w.@-]+(?:\/[\w.@*-]+)+\/?)`/g)) {
      const quoted = match[1];
      if (!topLevel.has(quoted.split('/')[0])) continue;
      const found = quoted.includes('*') ? globSync(quoted, { cwd: root }).length > 0 : existsSync(join(root, quoted));
      if (found) continue;
      try {
        // Ignored paths, such as the Pagefind index, are build outputs. The trailing slash lets
        // directory-only patterns match a directory that has not been built yet.
        git('check-ignore', '--no-index', quoted, quoted.replace(/\/?$/, '/'));
      } catch {
        missing.push(`${path}:${lineOf(text, match.index)} ${quoted}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('documentation is written in English outside code', () => {
  const japanese: string[] = [];
  for (const path of markdownFiles) {
    const lines = prose(read(path))
      .replace(/`[^`\n]*`/g, '')
      .split('\n');
    lines.forEach((line, index) => {
      if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(line)) japanese.push(`${path}:${index + 1}`);
    });
  }
  assert.deepEqual(japanese, []);
});

test('numbers restated in Markdown match the code that defines them', () => {
  const packageJson = JSON.parse(read('package.json'));
  const nodeMajor = Number(/\d+/.exec(packageJson.engines.node)?.[0]);
  const hourlyDays = historyLimitHours / 24;
  const facts: Array<[RegExp, number]> = [
    [/Node\.js (\d+)/g, nodeMajor],
    [/\b(\d+)-hour hourly/g, historyLimitHours],
    [/\b(\d+)-day daily/g, dailyHistoryLimitDays],
    [/[Hh]ourly (?:values are kept for|\(up to) (\d+) days/g, hourlyDays],
    [/daily (?:values for|\(up to) (\d+) days/g, dailyHistoryLimitDays],
    [/day (\d+) \(hourly retention reached\)/g, hourlyDays + 1],
    [/day (\d+) \(daily retention reached\)/g, dailyHistoryLimitDays + 1],
    [/larger `limit`, up to (\d+)/g, maxResultLimit],
  ];
  const npmVersion = /\d+\.\d+\.\d+/.exec(packageJson.devEngines.packageManager.version)?.[0];
  const wrong: string[] = [];
  for (const path of markdownFiles) {
    const text = read(path);
    for (const [pattern, expected] of facts) {
      for (const match of text.matchAll(pattern)) {
        if (Number(match[1]) !== expected)
          wrong.push(`${path}:${lineOf(text, match.index)} “${match[0]}”, expected ${expected}`);
      }
    }
    for (const match of text.matchAll(/\bnpm (\d+\.\d+\.\d+)/g)) {
      if (match[1] !== npmVersion)
        wrong.push(`${path}:${lineOf(text, match.index)} “${match[0]}”, expected ${npmVersion}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('Cloudflare plans are named only in the plans file and the architecture summary', () => {
  // Plan facts live in infra/cloudflare-plans.json. Everything else links to it, so a plan change
  // cannot leave a stale mention behind.
  const { workers: plans } = JSON.parse(read('infra/cloudflare-plans.json'));
  const summary = Object.entries(plans.environments as Record<string, string>)
    .map(([env, plan]) => `${plans.plans[plan].name} in ${env}`)
    .join(', ');
  const summaryRow = `| Cloudflare Workers, D1, R2 (${summary}) |`;
  assert.ok(read('docs/architecture.md').includes(summaryRow), `docs/architecture.md must state “${summaryRow}”`);

  // Workers plans, and the zone plan that the WAF rules depend on.
  const planName =
    /\bWorkers (?:Free|Paid)\b|\bfree[- ]tier\b|\bfree allowance\b|\bCloudflare Free\b|\bFree[- ]plan\b|\bFree (?:zone|rate limit)|\b(?:Pro|Business|Enterprise) plan\b/gi;
  const exempt = new Set([
    'infra/cloudflare-plans.json',
    'tests/docs.test.ts',
    'worker-configuration.d.ts',
    'package-lock.json',
  ]);
  const files = git('ls-files', '*.md', '*.ts', '*.mjs', '*.js', '*.tf', '*.hcl', '*.json', '*.jsonc', '*.yml', '*.sh')
    .split('\n')
    .filter((path) => path && !exempt.has(path) && existsSync(join(root, path)));
  const stray: string[] = [];
  for (const path of files) {
    const text = read(path);
    for (const match of text.matchAll(planName)) {
      const line = text.split('\n')[lineOf(text, match.index) - 1];
      if (path === 'docs/architecture.md' && line.startsWith(summaryRow)) continue;
      stray.push(`${path}:${lineOf(text, match.index)} “${match[0]}”`);
    }
  }
  assert.deepEqual(stray, [], 'Link to infra/cloudflare-plans.json instead of naming the plan');
});

test('npm scripts named in Markdown exist', () => {
  const scripts = Object.keys(JSON.parse(read('package.json')).scripts);
  const unknown: string[] = [];
  for (const path of markdownFiles) {
    const text = read(path);
    for (const match of text.matchAll(/\bnpm (?:run ([\w:-]+)|(test)\b)/g)) {
      if (!scripts.includes(match[1] ?? match[2])) unknown.push(`${path}:${lineOf(text, match.index)} ${match[0]}`);
    }
  }
  assert.deepEqual(unknown, []);
});

test('Cron expressions quoted in Markdown are configured triggers', () => {
  const crons: string[] = JSON.parse(read('wrangler.jsonc')).triggers.crons;
  const unknown: string[] = [];
  for (const path of markdownFiles) {
    const text = read(path);
    for (const match of text.matchAll(/"((?:[\d*,/-]+ ){4}[\d*,/-]+)"(?:,\s*(\d+)\])?/g)) {
      const [, cron, minute] = match;
      const minutes = cron.split(' ')[0].split(',');
      if (!crons.includes(cron) || (minute !== undefined && !minutes.includes(minute))) {
        unknown.push(`${path}:${lineOf(text, match.index)} ${match[0]}`);
      }
    }
  }
  assert.deepEqual(unknown, []);
});

test('the README lists exactly the MCP tools the server registers', async () => {
  const env = {
    DB: {},
    REQUEST_LIMIT: { limit: async () => ({ success: true }) },
    READ_LIMIT: { limit: async () => ({ success: true }) },
    MCP_USAGE: { writeDataPoint() {} },
  } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request('https://powder.example/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
    env,
    ctx,
  );
  const registered = ((await response.json()) as { result: { tools: Array<{ name: string }> } }).result.tools
    .map(({ name }) => name)
    .sort();
  const section = /^### Tools\n([\s\S]*?)^#/m.exec(read('README.md'))?.[1] ?? '';
  const listed = [...section.matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1]).sort();
  assert.ok(registered.length > 0);
  assert.deepEqual(listed, registered);
});
