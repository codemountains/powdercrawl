import type { JmaIssue } from '@powdercrawl/snow-data/jma/issues';
import type { Usage } from './usage';

type Dataset = 'weather' | 'snow1h' | 'hourly' | 'daily' | 'predaily' | 'season';

// NULL means clean, 0 means unusual but preserved, 1 means at least one field was quarantined.
export function issueState(dataset: Dataset) {
  return `(SELECT max(partial) FROM jma_issues WHERE dataset='${dataset}' AND target=?1 AND resolved_at IS NULL)`;
}

// A nationwide anomaly can take more space than its source CSV. Keep every
// row below D1's size limit even with three UTF-8 bytes per UTF-16 code unit.
function* issueParts(issues: JmaIssue[]) {
  const limit = 500_000;
  let part = '[';
  for (const issue of issues) {
    const record = JSON.stringify(issue);
    if (part.length > 1 && part.length + record.length > limit) {
      yield part + ']';
      part = '[';
    }
    if (record.length > limit) {
      // An oversized field is split at the JSON text level so concatenation
      // recovers the original value, even for structured AMeDAS inputs.
      const raw = JSON.stringify(issue.raw);
      for (let i = 0; i < raw.length; i += 100_000) {
        yield JSON.stringify([{ ...issue, raw: raw.slice(i, i + 100_000), jsonOffset: i }]);
      }
    } else {
      if (part.length > 1) part += ',';
      part += record;
    }
  }
  if (part.length > 1) yield part + ']';
}

// Execute in the publication batch before changing the revision used by the guard.
// A late writer must never clear another publication's quarantine.
export function issueWrites(
  db: D1Database,
  usage: Usage,
  dataset: Dataset,
  target: number,
  previous: number | null | 'restore',
  issues: JmaIssue[],
  guard: string,
  bindings: (number | string | null)[],
) {
  const statements: D1PreparedStatement[] = [];
  const now = Date.now();
  const allowed = `WITH publication AS (SELECT ${guard} AS ok)`;
  // A newer daily/season slot can supersede a publication that completed
  // after our read. Its issues must be resolved in the same transaction, too.
  const restoring = previous === 'restore';
  if (!restoring && (previous !== null || dataset === 'daily' || dataset === 'predaily' || dataset === 'season')) {
    statements.push(
      db
        .prepare(`${allowed} UPDATE jma_issues SET resolved_at=?
      WHERE dataset=? AND target=? AND resolved_at IS NULL AND (SELECT ok FROM publication)`)
        .bind(...bindings, now, dataset, target),
    );
  }
  if (issues.length) {
    const quarantined = issues.filter((issue) => issue.reason === 'format').length;
    if (quarantined) usage.quarantined = true;
    // Keep the raw input in D1 only. Bound the log line even for a nationwide format change.
    console.warn(
      JSON.stringify({
        operation: 'jma_station_issue',
        dataset,
        target,
        count: issues.length,
        quarantined,
        examples: issues.slice(0, 5).map(({ stationId, element, reason }) => ({
          stationId: /^\d{5}$/.test(stationId) ? stationId : null,
          element,
          reason,
        })),
      }),
    );
    // Restoring one missing product from an archived revision must retain
    // any issues recorded for the other products in the same publication.
    const next = restoring
      ? "(SELECT coalesce(max(part)+1,0) FROM jma_issues WHERE dataset='hourly' AND target=?1 AND resolved_at IS NULL)"
      : '?';
    let part = 0;
    for (const details of issueParts(issues)) {
      statements.push(
        db
          .prepare(`${allowed} INSERT INTO jma_issues(dataset,target,detected_at,partial,part,details)
        SELECT ?,?,?,?,${next},? FROM publication WHERE ok`)
          .bind(...bindings, dataset, target, now, Number(quarantined > 0), ...(restoring ? [] : [part++]), details),
      );
    }
  }
  return statements;
}
