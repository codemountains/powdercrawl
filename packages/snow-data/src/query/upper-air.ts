import { HOUR } from '../jma/source.ts';
import { integer, type QueryContext } from './context.ts';
import { RequestInputError } from './filters.ts';
import { jstTimestamp } from './hourly-time.ts';

export const upperAirReferenceAt = (now: number) => Math.floor(now / (12 * HOUR)) * 12 * HOUR;
/** Anchors a sounding by the JST date and hour of its returned referenceAt, such as sounding-2026-12-18-21. */
export const upperAirSoundingId = (referenceAt: string) => 'sounding-' + referenceAt.slice(0, 13).replace('T', '-');
export interface UpperAirStation {
  wmoStationId: string;
  name: string;
  latitude: number;
  longitude: number;
  url: string;
}
export interface UpperAirLevel {
  pressureHpa: number;
  status: 'reported' | 'level_absent' | 'missing';
  levelAt: string | null;
  temperatureC: number | null;
  dewPointC: number | null;
  relativeHumidityPercent: number | null;
  geopotentialHeightGpm: number | null;
  windDirectionDeg: number | null;
  windSpeedMs: number | null;
}
export interface UpperAirObservation {
  referenceAt: string;
  status: 'received' | 'not_received' | 'unavailable' | 'before_start';
  launchAt: string | null;
  levels: UpperAirLevel[];
  source: {
    bulletin: string;
    bbb: string;
    updateSequence: number;
    cacheModifiedAt: string;
    fetchedAt: string;
    publishedAt: string;
    sha256: string;
    objectUrl: string;
  } | null;
}
export interface UpperAirSnapshot {
  referenceAt: string;
  latestScheduledAt: string;
  expectedStations: number;
  receivedStations: number;
  stations: (UpperAirStation & UpperAirObservation)[];
  url: string;
  source: typeof source;
}
export interface UpperAirHistory {
  station: UpperAirStation;
  observations: UpperAirObservation[];
  url: string;
  source: typeof source;
}
const source = {
  producer: 'JMA',
  network: 'WIS 2.0',
  policy: 'core',
  processing: 'Powdercrawl extraction, unit conversion and calculation of relative humidity over liquid water',
};

const interval = 12 * HOUR;
export const upperAirHistoryDays = 7;
export const upperAirPressures = [850, 700, 500] as const;

interface Row {
  wmo_id: string;
  name: string;
  name_en: string;
  latitude: number;
  longitude: number;
  reference_at: number;
  first_reference: number | null;
  failed: number;
  report_id: string | null;
  bulletin: string;
  bbb: string;
  update_sequence: number;
  cache_modified_at: number;
  source_url: string;
  fetched_at: number;
  published_at: number;
  launch_at: number | null;
  pressure_hpa: number | null;
  offset_seconds: number | null;
  temperature_centi_k: number | null;
  dew_point_centi_k: number | null;
  height_gpm: number | null;
  wind_direction_deg: number | null;
  wind_speed_tenths: number | null;
}

const observationsSql = `
  SELECT s.*, t.reference_at, c.published_at, r.report_id, r.launch_at, r.bulletin, r.bbb,
    r.update_sequence,r.fetched_at,r.source_url,r.cache_modified_at,
    l.pressure_hpa,l.offset_seconds,l.temperature_centi_k,l.dew_point_centi_k,l.height_gpm,l.wind_direction_deg,l.wind_speed_tenths,
    (SELECT first_reference FROM upper_air_start WHERE id=1) AS first_reference,
    c.report_id IS NULL AND (EXISTS (
      SELECT 1 FROM upper_air_listing_failures WHERE reference_at=t.reference_at
    ) OR EXISTS (
      SELECT 1 FROM upper_air_ingests i WHERE i.wmo_id=s.wmo_id AND i.reference_at=t.reference_at
        AND i.state IN ('failed','quarantined','expired')
    )) AS failed
  FROM times t CROSS JOIN upper_air_stations s
  LEFT JOIN upper_air_current c ON c.wmo_id=s.wmo_id AND c.reference_at=t.reference_at
  LEFT JOIN upper_air_reports r ON r.report_id=c.report_id
  LEFT JOIN upper_air_levels l ON l.report_id=r.report_id AND (?3 IS NULL OR l.pressure_hpa=?3)
`;

function grouped(rows: Row[], key: 'wmo_id' | 'reference_at') {
  const groups = new Map<number | string, Row[]>();
  for (const row of rows) {
    const group = groups.get(row[key]);
    if (group) group.push(row);
    else groups.set(row[key], [row]);
  }
  return groups.values();
}

function station(q: QueryContext, r: Row): UpperAirStation {
  return {
    wmoStationId: r.wmo_id,
    name: q.lang === 'ja' ? r.name : r.name_en,
    latitude: r.latitude,
    longitude: r.longitude,
    url: q.base + '/upper-air/' + r.wmo_id,
  };
}

// Murphy & Koop (2005), equation 10. Natural log of saturation vapour pressure over liquid water in Pa.
function logSaturationPressure(k: number) {
  const log = Math.log(k);
  return (
    54.842763 -
    6763.22 / k -
    4.21 * log +
    0.000367 * k +
    Math.tanh(0.0415 * (k - 218.8)) * (53.878 - 1331.22 / k - 9.44523 * log + 0.014025 * k)
  );
}

export function relativeHumidityPercent(temperatureCentiK: number | null, dewPointCentiK: number | null) {
  if (temperatureCentiK === null || dewPointCentiK === null) return null;
  const t = temperatureCentiK / 100;
  const td = dewPointCentiK / 100;
  if (!(t > 123 && t < 332 && td > 123 && td < 332)) return null;
  return 100 * Math.exp(logSaturationPressure(td) - logSaturationPressure(t));
}

function observation(rows: Row[], pressure?: number): UpperAirObservation {
  const r = rows[0];
  const launch = r.launch_at;
  const received = r.report_id !== null;
  const beforeStart = r.first_reference !== null && r.reference_at < r.first_reference;
  const levels: UpperAirLevel[] = [];
  if (received)
    for (const pressureHpa of pressure ? [pressure] : upperAirPressures) {
      const l = rows.find((row) => row.pressure_hpa === pressureHpa);
      const full =
        l &&
        l.temperature_centi_k !== null &&
        l.dew_point_centi_k !== null &&
        l.height_gpm !== null &&
        l.wind_direction_deg !== null &&
        l.wind_speed_tenths !== null;
      const humidity = l ? relativeHumidityPercent(l.temperature_centi_k, l.dew_point_centi_k) : null;
      levels.push({
        pressureHpa,
        status: !l ? 'level_absent' : full ? 'reported' : 'missing',
        levelAt:
          launch !== null && l && l.offset_seconds !== null ? jstTimestamp(launch + l.offset_seconds * 1000) : null,
        temperatureC: l && l.temperature_centi_k !== null ? (l.temperature_centi_k - 27315) / 100 : null,
        dewPointC: l && l.dew_point_centi_k !== null ? (l.dew_point_centi_k - 27315) / 100 : null,
        relativeHumidityPercent: humidity === null ? null : Number(humidity.toFixed(1)),
        geopotentialHeightGpm: l?.height_gpm ?? null,
        windDirectionDeg: l?.wind_direction_deg ?? null,
        windSpeedMs: l && l.wind_speed_tenths !== null ? l.wind_speed_tenths / 10 : null,
      });
    }
  return {
    referenceAt: jstTimestamp(r.reference_at),
    launchAt: launch === null ? null : jstTimestamp(launch),
    status: received ? 'received' : beforeStart ? 'before_start' : r.failed ? 'unavailable' : 'not_received',
    levels,
    source:
      r.report_id === null
        ? null
        : {
            bulletin: r.bulletin,
            bbb: r.bbb,
            updateSequence: r.update_sequence,
            cacheModifiedAt: jstTimestamp(r.cache_modified_at),
            fetchedAt: jstTimestamp(r.fetched_at),
            publishedAt: jstTimestamp(r.published_at),
            sha256: r.report_id,
            objectUrl: r.source_url,
          },
  };
}

function checkPressure(value?: number) {
  if (value !== undefined && !upperAirPressures.some((p) => p === value))
    throw new RequestInputError('Use 850, 700 or 500 hPa.', 'Unknown pressure level');
}

export async function upperAirObservations(
  q: QueryContext,
  referenceAt?: string,
  pressureHpa?: number,
): Promise<UpperAirSnapshot> {
  checkPressure(pressureHpa);
  const latest = upperAirReferenceAt(q.now);
  const first = latest - (upperAirHistoryDays * 2 - 1) * interval;
  const ref = referenceAt === undefined ? null : Date.parse(referenceAt);
  if (
    referenceAt !== undefined &&
    (ref === null ||
      !Number.isFinite(ref) ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d(:00(\.0+)?)?(Z|[+-]\d\d:\d\d)$/.test(referenceAt) ||
      new Date(referenceAt.slice(0, 10)).toISOString().slice(0, 10) !== referenceAt.slice(0, 10) ||
      ref % interval !== 0 ||
      ref < first ||
      ref > latest)
  ) {
    throw new RequestInputError(
      'Use a scheduled time at 09:00 or 21:00 JST in the last seven days, such as 2026-12-18T21:00:00+09:00.',
      'Invalid upper-air time',
    );
  }
  const rows = await q.read<Row>(
    'upperAirObservations',
    `WITH times(reference_at) AS (
    SELECT coalesce(?4,(SELECT max(reference_at) FROM upper_air_current WHERE reference_at BETWEEN ?1 AND ?2),?2)
  ) ${observationsSql} ORDER BY s.wmo_id`,
    [first, latest, pressureHpa ?? null, ref],
  );
  const stations = Array.from(grouped(rows, 'wmo_id'), (group) => {
    const site = station(q, group[0]);
    const report = observation(group, pressureHpa);
    return { ...site, ...report, url: site.url + '#' + upperAirSoundingId(report.referenceAt) };
  });
  return {
    referenceAt: jstTimestamp(rows[0].reference_at),
    latestScheduledAt: jstTimestamp(latest),
    expectedStations: stations.length,
    receivedStations: stations.filter((s) => s.status === 'received').length,
    stations,
    url: q.base + '/upper-air',
    source,
  };
}

export async function upperAirHistory(
  q: QueryContext,
  id: string,
  days = upperAirHistoryDays,
  pressureHpa?: number,
): Promise<UpperAirHistory | null> {
  checkPressure(pressureHpa);
  integer(days, 1, upperAirHistoryDays, 'days');
  const rows = await q.read<Row>(
    'upperAirHistory',
    `WITH RECURSIVE times(reference_at) AS (
    VALUES (?1) UNION ALL SELECT reference_at - ?2 FROM times LIMIT ?4
  ) ${observationsSql} WHERE s.wmo_id=?5 ORDER BY t.reference_at`,
    [upperAirReferenceAt(q.now), interval, pressureHpa ?? null, days * 2, id],
  );
  if (!rows.length) return null;
  const site = station(q, rows[0]);
  return {
    station: site,
    observations: Array.from(grouped(rows, 'reference_at'), (group) => observation(group, pressureHpa)),
    url: site.url,
    source,
  };
}
