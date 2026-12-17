// Exhaustive check of upper-air report selection (apps/worker/src/ingest/upper-air/publish.ts).
// Runs the real publish() against Miniflare D1 and R2. Explores every arrival order of every
// delivered set in the bounded universe, including two overlapping invocations, and checks:
//   P1 no rollback: upper_air_current only ever moves to a report that ranks higher.
//   P2 convergence: once no job is pending and none was quarantined, the current report is the best delivered one.
//   P3 nothing lost: no job is marked processed while its report ranks above the current one.
//   P4 progress: running a pending job alone always changes state, so no job stays pending forever.
// Run from the repository root: node --import tsx .claude/skills/verify-upper-air-selection/check.ts
import { readFileSync } from 'node:fs';
import { sha256Hex } from '@powdercrawl/snow-data/digest';
import { decodeUpperAir } from '@powdercrawl/snow-data/jma/upper-air';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { emptyUsage } from '../../../apps/worker/src/ingest/shared/usage';
import { type Job, publish, Quarantine, rawPrefix } from '../../../apps/worker/src/ingest/upper-air/publish';
import { applyMigrations } from '../../../tests/support/migrations.mjs';

const MAX_SET = Number(process.env.MAX_SET ?? 3);
const fixture = (name: string) =>
  readFileSync(new URL(`../../../tests/fixtures/jma/upper-air/${name}.bufr`, import.meta.url));

// Universe: Shionomisaki 2026-12-16 00 UTC. Release 1 completion; release 2 interim and completion.
// Each bulletin can carry revisions 0..2 as JMA sends them: GTS heading CCA/CCB, BUFR update
// sequence 1/2, and a changed body (one surface byte, which keeps the radiosonde identity).
interface Report {
  name: string;
  bytes: Buffer;
  sha256: string;
  completion: boolean;
  release: number;
  revision: number;
}
const universe: Report[] = [];
for (const file of ['IUSC68-1', 'IUKC68-2', 'IUSC68-2']) {
  for (const revision of [0, 1, 2]) {
    const original = fixture(file);
    original[21 + 16] = revision;
    original[176] ^= revision;
    const bbb = ['', 'CCA', 'CCB'][revision];
    const bytes = bbb
      ? Buffer.concat([original.subarray(0, 18), Buffer.from(' ' + bbb), original.subarray(18)])
      : original;
    const decoded = decodeUpperAir(bytes);
    universe.push({
      name: file + (bbb ? ' ' + bbb : ''),
      bytes,
      sha256: await sha256Hex(bytes),
      completion: decoded.bulletin.startsWith('IUSC'),
      release: decoded.releaseNumber!,
      revision,
    });
  }
}

// The intended order, written from the comments in publish.ts, independently of shouldPublish:
// a completion is kept until a later release also completes; otherwise the later release wins;
// within one bulletin, the later revision wins.
const rank = (r: Report) => [r.completion ? 1 : 0, r.release, r.revision];
function compare(a: Report, b: Report) {
  const [x, y] = [rank(a), rank(b)];
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
const bySha = new Map(universe.map((r) => [r.sha256, r]));
const label = (sha: string | null) => (sha ? bySha.get(sha)!.name : 'none');

const runtime = new Miniflare(
  convertV4MiniflareOptions({ modules: true, script: 'export default {}', d1Databases: ['DB'], r2Buckets: ['RAW'] }),
);
const db = await runtime.getD1Database('DB');
const raw = await runtime.getR2Bucket('RAW');
await applyMigrations(db);
const log = console.log;
console.log = () => {}; // publish() logs each publication.

// One ingest row per (report, copy). A second copy is the same object from the other cache.
const jobs = new Map<string, Job>();
async function job(report: Report, copy: number) {
  const key = report.sha256 + copy;
  if (jobs.has(key)) return jobs.get(key)!;
  const { referenceAt, wmoId, bulletin, bbb } = decodeUpperAir(report.bytes);
  const rawKey = rawPrefix(referenceAt) + bulletin + '/' + report.sha256 + '.bufr';
  await raw.put(rawKey, report.bytes);
  const cache = copy ? 'uk_us' : 'jp';
  const sourceUrl = `https://${cache}.example/${rawKey}`;
  const { id } = (await db
    .prepare(`INSERT INTO upper_air_ingests(cache,source_url,etag,size,cache_modified_at,reference_at,wmo_id,bulletin,bbb,
      detected_at,raw_key,sha256) VALUES (?,?,'"e"',?,?,?,?,?,?,?,?,?) RETURNING id`)
    .bind(
      cache,
      sourceUrl,
      report.bytes.length,
      referenceAt,
      referenceAt,
      wmoId,
      bulletin,
      bbb,
      referenceAt,
      rawKey,
      report.sha256,
    )
    .first<{ id: number }>())!;
  const value: Job = {
    id,
    cache,
    sourceUrl,
    etag: '"e"',
    size: report.bytes.length,
    modifiedAt: referenceAt,
    detectedAt: referenceAt,
    referenceAt,
    wmoId,
    bulletin,
    bbb,
    attempts: 0,
    rawKey,
    sha256: report.sha256,
  };
  jobs.set(key, value);
  return value;
}

const referenceAt = decodeUpperAir(universe[0].bytes).referenceAt;
const wmoId = decodeUpperAir(universe[0].bytes).wmoId;

type Outcome = 'processed' | 'pending' | 'quarantined';
const cache = new Map<string, { current: string | null; outcomes: Outcome[] }>();

// Run jobs as overlapping invocations: each reads upper_air_current, then their D1 batches commit
// in the listed order. One job is an invocation that runs alone. Depends only on the current row.
async function step(current: string | null, group: Job[]) {
  const key = current + '|' + group.map((j) => j.id).join(',');
  const hit = cache.get(key);
  if (hit) return hit;
  await db.prepare('DELETE FROM upper_air_current').run();
  if (current)
    await db
      .prepare('INSERT INTO upper_air_current(reference_at,wmo_id,report_id,published_at) VALUES (?,?,?,0)')
      .bind(referenceAt, wmoId, current)
      .run();
  await db
    .prepare(`UPDATE upper_air_ingests SET state='pending' WHERE id IN (${group.map((j) => j.id).join(',')})`)
    .run();
  const gates = group.map(() => {
    let release!: () => void;
    let reached!: () => void;
    const open = new Promise<void>((resolve) => (release = resolve));
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    return { open, arrived, release, reached };
  });
  const runs = group.map((j, i) => {
    const gated = new Proxy(db, {
      get(target, property) {
        if (property === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            gates[i].reached();
            await gates[i].open;
            return target.batch(statements);
          };
        const value = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return publish({ DB: gated, RAW: raw } as never, j, emptyUsage(), false).then(
      () => 'done' as const,
      (error) => {
        if (error instanceof Quarantine) return 'quarantined' as const;
        throw error;
      },
    );
  });
  // Every invocation reads before any commits, so later commits race against a stale read.
  await Promise.all(runs.map((run, i) => Promise.race([run, gates[i].arrived])));
  const results: string[] = [];
  for (const [i, run] of runs.entries()) {
    gates[i].release();
    results.push(await run);
  }
  const outcomes: Outcome[] = [];
  for (const [i, j] of group.entries()) {
    if (results[i] === 'quarantined') {
      // The scheduler marks a Quarantine error as terminal (schedule.ts).
      await db.prepare(`UPDATE upper_air_ingests SET state='quarantined' WHERE id=?`).bind(j.id).run();
      outcomes.push('quarantined');
    } else {
      const state = await db.prepare('SELECT state FROM upper_air_ingests WHERE id=?').bind(j.id).first('state');
      outcomes.push(state === 'processed' ? 'processed' : 'pending');
    }
  }
  const now = (await db.prepare('SELECT report_id FROM upper_air_current').first('report_id')) as string | null;
  const value = { current: now, outcomes };
  cache.set(key, value);
  return value;
}

interface Violation {
  property: string;
  delivered: string[];
  path: string[];
  detail: string;
}
const violations: Violation[] = [];
let explored = 0;
let quarantineSets = 0;

async function explore(delivered: { report: Report; job: Job }[]) {
  const names = delivered.map((d) => d.report.name + (d.job.cache === 'uk_us' ? ' (second copy)' : ''));
  const best = delivered.map((d) => d.report).reduce((a, b) => (compare(a, b) >= 0 ? a : b));
  const seen = new Set<string>();
  let sawQuarantine = false;
  const report = (property: string, path: string[], detail: string) => {
    if (!violations.some((v) => v.property === property && v.delivered.join() === names.join()))
      violations.push({ property, delivered: names, path: [...path], detail });
  };
  async function visit(current: string | null, states: Outcome[], path: string[]) {
    const key = current + '|' + states.join();
    if (seen.has(key)) return;
    seen.add(key);
    explored++;
    const pending = states.flatMap((s, i) => (s === 'pending' ? [i] : []));
    if (!pending.length) {
      const quarantined = states.includes('quarantined');
      if (quarantined) sawQuarantine = true;
      if (!quarantined && current !== best.sha256)
        report('P2 convergence', path, `ends at ${label(current)}, best delivered is ${best.name}`);
      return;
    }
    const groups = [
      ...pending.map((i) => [i]),
      ...pending.flatMap((i) => pending.filter((j) => j !== i).map((j) => [i, j])),
    ];
    for (const group of groups) {
      const result = await step(
        current,
        group.map((i) => delivered[i].job),
      );
      const next = [...states];
      for (const [k, i] of group.entries()) next[i] = result.outcomes[k];
      const move =
        group.length === 1
          ? `${names[group[0]]} runs alone`
          : `${group.map((i) => names[i]).join(' and ')} overlap; both read, then commit in that order`;
      const line = `${move}: current ${label(current)} -> ${label(result.current)}; ${group.map((i, k) => `${names[i]} ${result.outcomes[k]}`).join(', ')}`;
      const nextPath = [...path, line];
      if (result.current !== current && current && compare(bySha.get(result.current!)!, bySha.get(current)!) <= 0)
        report('P1 no rollback', nextPath, `current moved from ${label(current)} to ${label(result.current)}`);
      for (const [i, state] of next.entries())
        if (state === 'processed' && result.current && compare(delivered[i].report, bySha.get(result.current)!) > 0)
          report(
            'P3 nothing lost',
            nextPath,
            `${names[i]} is processed but ranks above current ${label(result.current)}`,
          );
      if (group.length === 1 && result.current === current && next[group[0]] === 'pending')
        report('P4 progress', nextPath, `${names[group[0]]} stays pending when it runs alone`);
      await visit(result.current, next, nextPath);
    }
  }
  await visit(
    null,
    delivered.map(() => 'pending'),
    [],
  );
  if (sawQuarantine) quarantineSets++;
}

function* subsets<T>(items: T[], size: number, start = 0): Generator<T[]> {
  if (!size) return yield [];
  for (let i = start; i <= items.length - size; i++)
    for (const rest of subsets(items, size - 1, i + 1)) yield [items[i], ...rest];
}

let sets = 0;
for (let size = 1; size <= MAX_SET; size++) {
  for (const chosen of subsets(universe, size)) {
    // Each set as delivered once, and with one report delivered by both caches.
    for (const duplicate of [-1, ...chosen.keys()]) {
      const delivered = [];
      for (const report of chosen) delivered.push({ report, job: await job(report, 0) });
      if (duplicate >= 0) delivered.push({ report: chosen[duplicate], job: await job(chosen[duplicate], 1) });
      await explore(delivered);
      sets++;
    }
  }
}
await runtime.dispose();
console.log = log;

console.log(
  `Checked ${sets} delivered sets (up to ${MAX_SET} distinct reports plus one duplicate copy) from ${universe.length} reports, ` +
    `${explored} states, ${cache.size} distinct publish runs. ${quarantineSets} sets quarantine a report on some path.`,
);
const quarantines = new Set<string>();
for (const [key, { outcomes }] of cache) {
  const [current, ids] = key.split('|');
  const group = ids.split(',').map(Number);
  if (group.length === 1 && outcomes[0] === 'quarantined') {
    const job = [...jobs.values()].find((j) => j.id === group[0])!;
    quarantines.add(`${label(job.sha256)} while ${label(current === 'null' ? null : current)} is current`);
  }
}
if (quarantines.size)
  console.log(`Quarantined (left out of P2), ${quarantines.size} kinds:\n  ` + [...quarantines].sort().join('\n  '));
if (!violations.length) {
  console.log('PASS P1 no rollback, P2 convergence, P3 nothing lost, P4 progress');
} else {
  const byProperty = Map.groupBy(violations, (v) => v.property);
  for (const [property, list] of byProperty) {
    const shortest = list.reduce((a, b) => (b.path.length < a.path.length ? b : a));
    console.log(`\nFAIL ${property}: ${list.length} delivered sets. Shortest counterexample:`);
    console.log(`  delivered: ${shortest.delivered.join(', ')}`);
    for (const [i, line] of shortest.path.entries()) console.log(`  ${i + 1}. ${line}`);
    console.log(`  => ${shortest.detail}`);
  }
  process.exitCode = 1;
}
