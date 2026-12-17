import { sha256Hex } from '@powdercrawl/snow-data/digest';
import { decodeUpperAir } from '@powdercrawl/snow-data/jma/upper-air';
import { type IngestEnv, putRaw, readRaw } from '../shared/raw';
import { measureD1, type Usage } from '../shared/usage';
import { type Candidate, downloadObject } from './cache';

export type Job = Candidate & {
  id: number;
  detectedAt: number;
  attempts: number;
  rawKey: string | null;
  sha256: string | null;
};
type Report = ReturnType<typeof decodeUpperAir>;
interface Current extends Pick<Report, 'launchAt' | 'serialNumber' | 'ascensionNumber' | 'releaseNumber'> {
  decoder_version: number;
  report_id: string;
  bulletin: string;
  update_sequence: number;
  bbb: string;
  body_digest: string;
}

export class Quarantine extends Error {}

export function rawPrefix(referenceAt: number) {
  return 'raw/wis2/' + new Date(referenceAt).toISOString().slice(0, 13).replace(/\D/g, '') + '/';
}

async function load(env: IngestEnv, item: Job, usage: Usage, allowDownload: boolean) {
  if (item.rawKey) {
    const recovered = await readRaw(env, item.rawKey, usage);
    if (recovered) {
      if (recovered.sha256 !== item.sha256 || (await sha256Hex(recovered.bytes)) !== item.sha256)
        throw new Quarantine('R2 checksum mismatch');
      return { ...recovered, key: item.rawKey };
    }
  }
  if (!allowDownload) return null;
  const bytes = await downloadObject(item, usage);
  const fetchedAt = Date.now();
  const sha256 = await sha256Hex(bytes);
  if (item.sha256 && item.sha256 !== sha256) throw new Quarantine('object changed during recovery');
  const key = rawPrefix(item.referenceAt) + item.bulletin + '/' + sha256 + '.bufr';
  // Persist the recovery key before the immutable write. A stopped invocation
  // resumes with the same bytes even if both cache entries have disappeared.
  await measureD1(
    usage,
    env.DB.prepare(`UPDATE upper_air_ingests SET raw_key=?, sha256=?, fetched_at=?
    WHERE id=? AND state IN ('pending','failed')`)
      .bind(key, sha256, fetchedAt, item.id)
      .run(),
  );
  const stored = await putRaw(
    env,
    key,
    bytes,
    {
      sourceUrl: item.sourceUrl,
      sha256,
      fetchedAt,
      metadata: {
        cache: item.cache,
        etag: item.etag,
        modified: String(item.modifiedAt),
        detected: String(item.detectedAt),
      },
    },
    usage,
    'application/octet-stream',
  );
  if (!stored) {
    const existing = await readRaw(env, key, usage);
    if (!existing || existing.sha256 !== sha256 || (await sha256Hex(existing.bytes)) !== sha256)
      throw new Quarantine('R2 checksum mismatch');
    return { ...existing, key };
  }
  return { bytes, sha256, fetchedAt, key };
}

function decode(bytes: Uint8Array) {
  try {
    return decodeUpperAir(bytes);
  } catch (error) {
    throw new Quarantine(String(error));
  }
}

// A pre-migration publication can still be selected when a second launch
// arrives or is replayed from quarantine. Recover its identity from the
// original bytes rather than guessing from the nominal time or arrival order.
async function identifyCurrent(env: IngestEnv, current: Current, item: Job, usage: Usage) {
  const key = rawPrefix(item.referenceAt) + current.bulletin + '/' + current.report_id + '.bufr';
  const file = await readRaw(env, key, usage);
  if (!file || file.sha256 !== current.report_id || (await sha256Hex(file.bytes)) !== current.report_id)
    throw new Quarantine('cannot verify original BUFR for published release');
  const original = decode(new Uint8Array(file.bytes));
  if (
    original.wmoId !== item.wmoId ||
    original.referenceAt !== item.referenceAt ||
    original.bulletin !== current.bulletin ||
    original.launchAt !== current.launchAt
  )
    throw new Quarantine('published report and original BUFR disagree');
  const { serialNumber, ascensionNumber, releaseNumber } = original;
  await measureD1(
    usage,
    env.DB.prepare(`UPDATE upper_air_reports
    SET serial_number=?,ascension_number=?,release_number=?,decoder_version=2
    WHERE report_id=? AND decoder_version=1`)
      .bind(serialNumber, ascensionNumber, releaseNumber, current.report_id)
      .run(),
  );
  return { ...current, serialNumber, ascensionNumber, releaseNumber };
}

function revision(bbb: string) {
  return bbb.startsWith('CC') || bbb.startsWith('AA') ? bbb : '';
}

function shouldPublish(current: Current | undefined, next: Report, digest: string) {
  if (next.releaseNumber === null) throw new Quarantine('missing radiosonde release number');
  if (!current) return true;
  if (current.releaseNumber === null) throw new Quarantine('missing published release number');

  const sameRelease = current.releaseNumber === next.releaseNumber;
  // Serial and ascension numbers corroborate identity, not chronology.
  if (
    (current.serialNumber !== null &&
      next.serialNumber !== null &&
      (current.serialNumber === next.serialNumber) !== sameRelease) ||
    (current.ascensionNumber !== null &&
      next.ascensionNumber !== null &&
      (current.ascensionNumber === next.ascensionNumber) !== sameRelease)
  )
    throw new Quarantine('conflicting radiosonde identity');
  if (!sameRelease) {
    if (
      current.launchAt === null ||
      next.launchAt === null ||
      Math.sign(next.launchAt - current.launchAt) !== Math.sign(next.releaseNumber - current.releaseNumber)
    )
      throw new Quarantine('conflicting radiosonde release order');
    // Keep a completion until the replacement flight also completes.
    // Revision markers apply only within a single flight.
    if (current.bulletin !== next.bulletin) return next.bulletin.startsWith('IUSC');
    return next.releaseNumber > current.releaseNumber;
  }
  if (current.launchAt !== null && next.launchAt !== null && current.launchAt !== next.launchAt)
    throw new Quarantine('conflicting launch times for one release');
  const before = revision(current.bbb);
  const after = revision(next.bbb);
  if (current.bulletin !== next.bulletin) {
    // A completion takes precedence in either arrival order. Revisions of
    // two different bulletin types have no common sequence to compare.
    if ((before || current.update_sequence) && (after || next.updateSequence))
      throw new Quarantine('conflicting correction across bulletin types');
    return next.bulletin.startsWith('IUSC');
  }
  // Corrections (CC) and amendments (AA) use independent letter sequences.
  const comparable = !before || !after || before.slice(0, 2) === after.slice(0, 2);
  const sequence = next.updateSequence - current.update_sequence;
  // A newer heading can restore the original BUFR body. Keep its revision
  // before deduplicating so a delayed earlier change cannot replace it.
  if (comparable && sequence >= 0 && after >= before && (sequence > 0 || after > before)) return true;
  if (digest === current.body_digest) return false;
  if (!comparable) throw new Quarantine('conflicting correction and amendment');
  if (sequence <= 0 && after <= before && (sequence < 0 || after < before)) return false;
  throw new Quarantine('conflicting bulletin contents or revision markers');
}

export async function publish(env: IngestEnv, item: Job, usage: Usage, allowDownload: boolean) {
  const file = await load(env, item, usage, allowDownload);
  if (!file) return false;
  const { bytes, sha256, fetchedAt } = file;
  const raw = new Uint8Array(bytes);
  const report = decode(raw);
  if (
    report.bulletin !== item.bulletin ||
    report.referenceAt !== item.referenceAt ||
    report.wmoId !== item.wmoId ||
    report.bbb !== item.bbb
  ) {
    throw new Quarantine('cache key and BUFR disagree');
  }
  const bodyDigest = await sha256Hex(raw.subarray(raw.indexOf(10) + 1));
  const db = env.DB;
  const {
    results: [selected],
  } = await measureD1(
    usage,
    db
      .prepare(`SELECT r.report_id,r.bulletin,r.bbb,r.update_sequence,r.body_digest,r.decoder_version,
      r.launch_at launchAt,r.serial_number serialNumber,r.ascension_number ascensionNumber,r.release_number releaseNumber
    FROM upper_air_current c JOIN upper_air_reports r ON r.report_id=c.report_id
    WHERE c.reference_at=? AND c.wmo_id=?`)
      .bind(report.referenceAt, report.wmoId)
      .all<Current>(),
  );
  const current =
    selected?.decoder_version === 1 && selected.report_id !== sha256
      ? await identifyCurrent(env, selected, item, usage)
      : selected;
  const adopt = current?.report_id !== sha256 && shouldPublish(current, report, bodyDigest);
  const statements = [
    db
      .prepare(`INSERT INTO upper_air_reports
      (report_id,wmo_id,reference_at,launch_at,bulletin,bbb,update_sequence,cache_modified_at,source_url,fetched_at,body_digest,
       serial_number,ascension_number,release_number,decoder_version)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,2) ON CONFLICT(report_id) DO UPDATE SET
        serial_number=excluded.serial_number,ascension_number=excluded.ascension_number,
        release_number=excluded.release_number,decoder_version=2 WHERE upper_air_reports.decoder_version=1`)
      .bind(
        sha256,
        report.wmoId,
        report.referenceAt,
        report.launchAt,
        report.bulletin,
        report.bbb,
        report.updateSequence,
        item.modifiedAt,
        item.sourceUrl,
        fetchedAt,
        bodyDigest,
        report.serialNumber,
        report.ascensionNumber,
        report.releaseNumber,
      ),
    db
      .prepare(`INSERT INTO upper_air_levels
      (report_id,pressure_hpa,offset_seconds,temperature_centi_k,height_gpm,wind_direction_deg,wind_speed_tenths)
      SELECT ?,value->>'pressureHpa',value->>'offsetSeconds',value->>'temperatureCentiK',value->>'heightGpm',
        value->>'windDirectionDeg',value->>'windSpeedTenths' FROM json_each(?) WHERE true
      ON CONFLICT(report_id,pressure_hpa) DO NOTHING`)
      .bind(sha256, JSON.stringify(report.levels)),
  ];
  // Compare-and-swap: if another invocation won, leave this job pending so
  // the next attempt can compare against the actual winner.
  if (adopt)
    statements.push(
      db
        .prepare(`INSERT INTO upper_air_current(reference_at,wmo_id,report_id,published_at)
    VALUES (?,?,?,?) ON CONFLICT(reference_at,wmo_id) DO UPDATE SET report_id=excluded.report_id,
      published_at=excluded.published_at WHERE upper_air_current.report_id=?`)
        .bind(report.referenceAt, report.wmoId, sha256, Date.now(), current?.report_id ?? null),
    );
  // R2 keeps one copy per digest. A verified replay also resolves the
  // identical quarantine on the other cache, under the same publication guard.
  statements.push(
    db
      .prepare(`UPDATE upper_air_ingests SET state='processed',body_digest=?1,last_error=NULL,retry_at=0
    WHERE ((id=?2 AND state IN ('pending','failed')) OR
      (state='quarantined' AND sha256=?3 AND raw_key=?4 AND cache<>?5
       AND reference_at=?6 AND wmo_id=?7 AND bulletin=?8 AND bbb=?9))
    AND EXISTS (SELECT 1 FROM upper_air_current c WHERE c.reference_at=?6 AND c.wmo_id=?7 AND c.report_id=?10)`)
      .bind(
        bodyDigest,
        item.id,
        sha256,
        file.key,
        item.cache,
        report.referenceAt,
        report.wmoId,
        report.bulletin,
        report.bbb,
        adopt ? sha256 : current!.report_id,
      ),
  );
  const results = await measureD1(usage, db.batch(statements));
  if (adopt && results[2].meta.changes) {
    usage.published = true;
    usage.stations++;
    console.log(
      JSON.stringify({
        operation: 'upper_air.published',
        referenceAt: item.referenceAt,
        wmoId: item.wmoId,
        cache: item.cache,
        levels: report.levels.length,
        cacheModifiedAt: item.modifiedAt,
        detectionLagMs: item.detectedAt - item.modifiedAt,
        processingLagMs: Date.now() - item.detectedAt,
        cacheLagMs: Date.now() - item.modifiedAt,
        attempts: item.attempts + 1,
        restored: !!item.rawKey,
        correction: !!(revision(report.bbb) || report.updateSequence),
      }),
    );
  }
  return true;
}
