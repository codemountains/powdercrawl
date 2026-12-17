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

export async function readVerified(env: IngestEnv, key: string, digest: string | null, usage: Usage) {
  const file = await readRaw(env, key, usage);
  if (file && (file.sha256 !== digest || (await sha256Hex(file.bytes)) !== digest))
    throw new Quarantine('R2 checksum mismatch');
  return file;
}

async function load(env: IngestEnv, item: Job, usage: Usage, allowDownload: boolean) {
  if (item.rawKey) {
    const recovered = await readVerified(env, item.rawKey, item.sha256, usage);
    if (recovered) return recovered;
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
    const existing = await readVerified(env, key, sha256, usage);
    if (!existing) throw new Quarantine('missing R2 object');
    return existing;
  }
  return { bytes, sha256, fetchedAt };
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

export function decodeChecked(raw: Uint8Array, item: Pick<Candidate, 'referenceAt' | 'wmoId' | 'bbb' | 'bulletin'>) {
  let report: Report;
  try {
    report = decodeUpperAir(raw);
  } catch (error) {
    throw new Quarantine(String(error));
  }
  if (
    report.bulletin !== item.bulletin ||
    report.referenceAt !== item.referenceAt ||
    report.wmoId !== item.wmoId ||
    report.bbb !== item.bbb
  ) {
    throw new Quarantine('cache key and BUFR disagree');
  }
  return report;
}

export async function publish(env: IngestEnv, item: Job, usage: Usage, allowDownload: boolean) {
  const file = await load(env, item, usage, allowDownload);
  if (!file) return false;
  const { bytes, sha256, fetchedAt } = file;
  const raw = new Uint8Array(bytes);
  const report = decodeChecked(raw, item);
  const bodyDigest = await sha256Hex(raw.subarray(raw.indexOf(10) + 1));
  const db = env.DB;
  const {
    results: [current],
  } = await measureD1(
    usage,
    db
      .prepare(`SELECT r.report_id,r.bulletin,r.bbb,r.update_sequence,r.body_digest,
      r.launch_at launchAt,r.serial_number serialNumber,r.ascension_number ascensionNumber,r.release_number releaseNumber
    FROM upper_air_current c JOIN upper_air_reports r ON r.report_id=c.report_id
    WHERE c.reference_at=? AND c.wmo_id=?`)
      .bind(report.referenceAt, report.wmoId)
      .all<Current>(),
  );
  const adopt = current?.report_id !== sha256 && shouldPublish(current, report, bodyDigest);
  const statements = [
    db
      .prepare(`INSERT INTO upper_air_reports
      (report_id,wmo_id,reference_at,launch_at,bulletin,bbb,update_sequence,cache_modified_at,source_url,fetched_at,body_digest,
       serial_number,ascension_number,release_number,decoder_version)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,2) ON CONFLICT(report_id) DO NOTHING`)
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
      (report_id,pressure_hpa,offset_seconds,temperature_centi_k,height_gpm,wind_direction_deg,wind_speed_tenths,dew_point_centi_k)
      SELECT ?,value->>'pressureHpa',value->>'offsetSeconds',value->>'temperatureCentiK',value->>'heightGpm',
        value->>'windDirectionDeg',value->>'windSpeedTenths',value->>'dewPointCentiK' FROM json_each(?) WHERE true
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
  statements.push(
    db
      .prepare(`UPDATE upper_air_ingests SET state='processed',body_digest=?,last_error=NULL
    WHERE id=? AND state IN ('pending','failed') AND EXISTS
      (SELECT 1 FROM upper_air_current c WHERE c.reference_at=? AND c.wmo_id=? AND c.report_id=?)`)
      .bind(bodyDigest, item.id, report.referenceAt, report.wmoId, adopt ? sha256 : current!.report_id),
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
