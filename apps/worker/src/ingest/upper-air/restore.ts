import { assertRawWrites, type IngestEnv } from '../shared/raw';
import { measureD1, type Usage } from '../shared/usage';
import { candidate } from './cache';
import { decodeChecked, type Job, publish, Quarantine, rawPrefix, readVerified } from './publish';

// Manual repair uses the same input validation and publication rules as Cron.
// It never contacts the upstream caches, including when an object expires mid-run.
function prepareRecovery(db: D1Database, referenceAt: number, object: R2Object) {
  const m = object.customMetadata;
  if (!m || (m.cache !== 'jp' && m.cache !== 'uk_us')) throw new Error('missing cache identity');
  const item = candidate(m.cache, m.sourceUrl, m.etag, object.size, Number(m.modified), Date.now());
  const fetchedAt = Number(m.fetchedAt);
  const detectedAt = Number(m.detected);
  if (
    !item ||
    item.referenceAt !== referenceAt ||
    !Number.isFinite(fetchedAt) ||
    !Number.isFinite(detectedAt) ||
    !/^[0-9a-f]{64}$/.test(m.sha256) ||
    object.key !== rawPrefix(referenceAt) + item.bulletin + '/' + m.sha256 + '.bufr'
  )
    throw new Error('invalid R2 recovery metadata');
  const statement = db
    .prepare(`INSERT INTO upper_air_ingests
    (cache,source_url,etag,size,cache_modified_at,reference_at,wmo_id,bulletin,bbb,detected_at,fetched_at,raw_key,sha256)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(source_url,etag,size,cache_modified_at) DO UPDATE SET
      state='pending',raw_key=excluded.raw_key,sha256=excluded.sha256,fetched_at=excluded.fetched_at,retry_at=0
    WHERE (sha256 IS NULL OR sha256=excluded.sha256) AND
      (state<>'processed' OR NOT EXISTS (SELECT 1 FROM upper_air_current c
        WHERE c.reference_at=excluded.reference_at AND c.wmo_id=excluded.wmo_id))
    RETURNING id, attempts`)
    .bind(
      item.cache,
      item.sourceUrl,
      item.etag,
      item.size,
      item.modifiedAt,
      referenceAt,
      item.wmoId,
      item.bulletin,
      item.bbb,
      detectedAt,
      fetchedAt,
      object.key,
      m.sha256,
    );
  return { statement, item: { ...item, detectedAt, rawKey: object.key, sha256: m.sha256 } };
}

async function recover(env: IngestEnv, job: Job, usage: Usage) {
  try {
    if (!(await publish(env, job, usage, false))) throw new Error('missing R2 object');
    usage.files++;
  } catch (error) {
    await measureD1(
      usage,
      env.DB.prepare(`UPDATE upper_air_ingests SET state=?,attempts=attempts+1,last_error=?
      WHERE id=? AND state='pending'`)
        .bind(error instanceof Quarantine ? 'quarantined' : 'failed', String(error).slice(0, 400), job.id)
        .run(),
    );
    throw error;
  }
}

// A decoder upgrade belongs to the immutable report, independent of the
// ingest ledger and of which revision is currently published.
async function upgradeReports(env: IngestEnv, referenceAt: number, usage: Usage, failures: string[]) {
  const db = env.DB;
  const { results } = await measureD1(
    usage,
    db
      .prepare(
        'SELECT report_id, bulletin, wmo_id AS wmoId, bbb FROM upper_air_reports WHERE reference_at=? AND decoder_version=1',
      )
      .bind(referenceAt)
      .all<{ report_id: string; bulletin: string; wmoId: string; bbb: string }>(),
  );
  let upgraded = 0;
  let missing = 0;
  for (const row of results) {
    const key = rawPrefix(referenceAt) + row.bulletin + '/' + row.report_id + '.bufr';
    try {
      const file = await readVerified(env, key, row.report_id, usage);
      if (!file) {
        missing++;
        continue;
      }
      const report = decodeChecked(new Uint8Array(file.bytes), { ...row, referenceAt });
      const updates = report.levels.map((level) =>
        db
          .prepare(
            `UPDATE upper_air_levels SET dew_point_centi_k=? WHERE report_id=? AND pressure_hpa=?
         AND EXISTS (SELECT 1 FROM upper_air_reports WHERE report_id=? AND decoder_version=1)`,
          )
          .bind(level.dewPointCentiK, row.report_id, level.pressureHpa, row.report_id),
      );
      const batch = await measureD1(
        usage,
        db.batch([
          ...updates,
          db
            .prepare('UPDATE upper_air_reports SET decoder_version=2 WHERE report_id=? AND decoder_version=1')
            .bind(row.report_id),
        ]),
      );
      if (batch[updates.length].meta.changes) {
        upgraded++;
        usage.files++;
      }
    } catch (error) {
      failures.push(key + ' ' + String(error));
    }
  }
  return { upgraded, missing };
}

export async function restoreUpperAir(env: IngestEnv, referenceAt: number, usage: Usage) {
  assertRawWrites(env);
  const objects: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.RAW.list({ prefix: rawPrefix(referenceAt), cursor, include: ['customMetadata'] });
    objects.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const failures: string[] = [];
  const { upgraded, missing } = await upgradeReports(env, referenceAt, usage, failures);
  const summary = () =>
    `再処理 ${usage.files}件、v2移行 ${upgraded}件、原本欠落 ${missing}件、失敗 ${failures.length}件`;
  if (!objects.length) throw new Error('No stored BUFR for this round. ' + summary());
  await measureD1(
    usage,
    env.DB.prepare(`INSERT INTO upper_air_start VALUES (1,?)
    ON CONFLICT(id) DO UPDATE SET first_reference=excluded.first_reference WHERE excluded.first_reference<first_reference`)
      .bind(referenceAt)
      .run(),
  );
  const candidates: ReturnType<typeof prepareRecovery>[] = [];
  for (const object of objects.sort((a, b) => a.uploaded.getTime() - b.uploaded.getTime())) {
    try {
      candidates.push(prepareRecovery(env.DB, referenceAt, object));
    } catch (error) {
      failures.push(object.key + ' ' + String(error));
    }
  }
  // Queue every revision against the same publication state. Publishing an
  // interim report must not hide a processed final or correction, even if
  // the repair stops and resumes between those publications.
  if (candidates.length) {
    const queued = await measureD1(
      usage,
      env.DB.batch<Pick<Job, 'id' | 'attempts'>>(candidates.map((c) => c.statement)),
    );
    for (const [index, result] of queued.entries()) {
      const row = result.results[0];
      if (!row) continue;
      const { item } = candidates[index];
      try {
        await recover(env, { ...item, ...row }, usage);
      } catch (error) {
        failures.push(item.rawKey + ' ' + String(error));
      }
    }
  }
  if (failures.length) throw new Error(summary() + ' First failure ' + failures[0]);
  return summary();
}
