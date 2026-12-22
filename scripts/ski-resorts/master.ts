import { URL } from 'node:url';
import { parse } from 'csv-parse/sync';
import { bounds, type Catalog, csv, type Resort } from './catalog.ts';
import { type Endpoint, type Pair, selectEndpoints } from './endpoints.ts';
import { type Bounds, checksum } from './gsi.ts';
import { distance, type Position } from './match.ts';
import { resortDetails } from './review.ts';
import { hasTerrainProfile, inside, type Observation, oneNetwork, unmappedResorts } from './survey.ts';
import type { TerrainMap } from './terrain-map.ts';

type Sample = (p: Position) => number | null;
type Decision = {
  status: 'verified' | 'estimated' | 'needs_review' | 'excluded';
  method: 'published' | 'terminals' | 'boundary' | 'pending' | 'inactive';
  points: Pair;
  reason?: string;
  evidence?: string;
};

const columns = ['版', '施設ID', '施設名', '判定', '上部経度', '上部緯度', '山麓経度', '山麓緯度', '根拠URL', 'メモ'];
const fields = [
  'resort_id',
  'name_ja',
  'prefecture_code',
  'municipality_code',
  'status',
  'method',
  'point_count',
  'upper_longitude',
  'upper_latitude',
  'upper_elevation_m',
  'base_longitude',
  'base_latitude',
  'base_elevation_m',
  'source_id',
  'evidence_url',
  'reason',
];

function published(data: Catalog, id: string): Pair {
  const points = data.published.filter((p) => p.resort_id === id && !p.area_id);
  if (!points.length) return [];
  function end(side: 'upper' | 'base'): Endpoint {
    const p = points.find((p) => p.end === side);
    if (!p) throw Error('Incomplete published pair: ' + id);
    return [p.longitude, p.latitude, p.elevation_m];
  }
  return [end('upper'), end('base')];
}

// A larger gap than this between the selected pair and the evidence needs a reviewer.
const tolerance = 50;

// Compare each side with the operator's height, or else with the terminals
// that were left out. An omitted lift may be the main one of this resort.
function doubt(r: Resort, [upper, base]: [Endpoint, Endpoint], omitted: (number | null)[]) {
  const heights = omitted.filter((z) => z !== null);
  const reasons: string[] = [];
  for (const [label, z, reference, beyond] of [
    ['上部', upper[2], r.upper_m, Math.max(upper[2], ...heights) - upper[2]],
    ['山麓', base[2], r.base_m, base[2] - Math.min(base[2], ...heights)],
  ] as const) {
    if (reference !== null) {
      const gap = Math.abs(z - reference);
      if (gap > tolerance)
        reasons.push(`${label}の候補が登録標高と${gap} m離れています。対象となる索道の範囲を確認してください。`);
    } else if (beyond > tolerance) {
      reasons.push(
        `隣接施設との重複や線の途切れなどで候補から外した索道に、${label}の候補より${beyond} m${label === '上部' ? '高い' : '低い'}末端があります。この施設の索道か確認してください。`,
      );
    } else if (heights.length < omitted.length) {
      reasons.push(`候補から外した索道に標高不明の末端があります。${label}の位置を確認してください。`);
    }
  }
  return reasons.join('');
}

// Use only complete routes contained by a single search window. A line
// crossing a neighbouring window cannot supply a point in that overlap.
// This is a geographic estimate, independent of whether a lift is running.
function terminals(r: Resort, routes: Observation[], neighbors: Resort[], map: TerrainMap) {
  const eligible: Observation[] = [];
  const candidates: Endpoint[] = [];
  const omitted: (number | null)[] = [];
  for (const o of routes) {
    const others = neighbors.filter((other) => o.resorts.includes(other.resort_id));
    if (
      !hasTerrainProfile(o) ||
      !o.coordinates.every((p) => inside(p, r)) ||
      others.some((other) => o.coordinates.every((p) => inside(p, other)))
    ) {
      omitted.push(o.start_m, o.end_m);
      continue;
    }
    const ends: [Position, number][] = [
      [o.coordinates[0], o.start_m],
      [o.coordinates.at(-1)!, o.end_m],
    ];
    let kept = false;
    for (const [p, z] of ends) {
      if (others.some((other) => inside(p, other))) {
        omitted.push(z);
        continue;
      }
      if ((r.upper_m !== null && z > r.upper_m + 30) || (r.base_m !== null && z < r.base_m - 30)) continue;
      // A terminal may be in a station building. Water is not a plausible site.
      if (map.obstruction(p) === 'water') {
        omitted.push(z);
        continue;
      }
      candidates.push([...p, z]);
      kept = true;
    }
    if (kept) eligible.push(o);
  }
  const points = selectEndpoints(candidates);
  let reason = '';
  if (!routes.length) reason = '地図に索道がありません。公式図や航空写真で滑走エリアを特定してください。';
  else if (!points.length)
    reason = 'この施設の上部・山麓を両方とも特定できません。滑走エリア内の高い地点と低い地点を指定してください。';
  else if (r.upper_m !== null && r.base_m !== null && points[0][2] - points[1][2] < (r.upper_m - r.base_m) / 2)
    reason = '近隣と重なる地点などを外すと、登録標高差の半分に届きません。対象となる索道の範囲を確認してください。';
  else if (!oneNetwork(eligible.map((o) => o.coordinates)))
    reason = '離れた索道群があります。同じ施設の滑走エリアか確認してください。';
  else if (/ロープウェ[イー]/.test(r.name_ja))
    reason = 'ロープウェイの上下の駅が滑走エリアに含まれるか確認してください。';
  else reason = doubt(r, points, omitted);
  return { points, reason };
}

export function extractMaster(
  data: Catalog,
  observations: Observation[],
  context: TerrainMap,
  snapshot: string,
  checks: ReadonlyMap<string, string> = new Map(),
  all = false,
) {
  const describe = resortDetails(data);
  const decisions = new Map<string, Decision>();
  const resorts = [];
  for (const r of data.resorts) {
    const id = r.resort_id;
    if (r.status === 'retired') {
      decisions.set(id, { status: 'excluded', method: 'inactive', reason: r.status, points: [] });
      continue;
    }
    const routes = observations.filter((o) => o.resorts.includes(id)).sort((a, b) => a.id.localeCompare(b.id));
    const saved = published(data, id);
    const box = bounds(r);
    const neighbors = data.resorts.filter(
      (other) =>
        other !== r && other.west <= r.east && other.east >= r.west && other.north >= r.south && other.south <= r.north,
    );
    const result = saved.length ? { points: saved, reason: '' } : terminals(r, routes, neighbors, context);
    const special =
      data.links.some((l) => l.resort_id === id && l.role !== 'ski') || data.overrides.some((o) => o.resort_id === id);
    const caution =
      checks.get(id) ??
      (!saved.length && special ? '移動用の設備や手動補正があります。滑走エリアの範囲を確認してください。' : '');
    const reason = caution || result.reason;
    if (reason) decisions.set(id, { status: 'needs_review', method: 'pending', points: [], reason });
    else if (saved.length) decisions.set(id, { status: 'verified', method: 'published', points: saved });
    else decisions.set(id, { status: 'estimated', method: 'terminals', points: result.points });
    resorts.push({
      ...describe(r),
      bounds: box,
      reason:
        reason ||
        (saved.length ? '確認済みの上部・山麓です。' : '索道末端から標高の最も高い地点と低い地点を選んでいます。'),
      lines: routes.map((o) => o.coordinates),
      points: caution ? [] : result.points,
      marks: context.marks?.(box) ?? [],
    });
  }
  // Hash the full survey before filtering. Existing drafts and CSVs from
  // this snapshot remain valid for the resorts still in scope.
  const version = 'boundary-v4-' + checksum(JSON.stringify([snapshot, resorts])).slice(0, 16);
  const unmapped = unmappedResorts(data.resorts, observations);
  for (const id of unmapped) decisions.delete(id);
  return {
    decisions,
    unmapped,
    review: { version, columns, resorts: resorts.filter((r) => !unmapped.has(r.id)), all },
  };
}
type Extraction = ReturnType<typeof extractMaster>;

// Corrections require the version of the manual decision the reviewer saw.
// A change to one decision must not invalidate drafts for other resorts.
function reviewVersion(version: string, decision: Decision) {
  return decision.method === 'boundary' ? version + '-' + checksum(JSON.stringify(decision)).slice(0, 16) : version;
}

// A small display grid keeps the standalone map usable offline. Never use
// the display resolution for the elevations written into the master.
export function relief([w, s, e, n]: Bounds, sample: Sample) {
  const size = (meters: number) => Math.min(180, Math.max(2, Math.ceil(meters / 10) + 1));
  const width = size(distance([w, s], [e, s]));
  const height = size(distance([w, s], [w, n]));
  const buffer = Buffer.alloc(width * height * 2);
  for (let i = 0; i < height; i++) {
    const latitude = n - ((n - s) * i) / (height - 1);
    for (let j = 0; j < width; j++) {
      const longitude = w + ((e - w) * j) / (width - 1);
      buffer.writeInt16LE(sample([longitude, latitude]) ?? -32768, 2 * (i * width + j));
    }
  }
  return { width, height, data: buffer.toString('base64') };
}

function rows(text: string, keys: readonly string[]) {
  const [header, ...records]: string[][] = parse(text, { bom: true, skip_empty_lines: true });
  if (!header || header.length !== keys.length || header.some((k, i) => k !== keys[i]))
    throw Error('Invalid columns: expected ' + keys.join(','));
  return records;
}

export function boundaryChecks(input: string, data: Catalog) {
  const ids = new Set(data.resorts.map((r) => r.resort_id));
  const checks = new Map<string, string>();
  for (const [id, reason] of rows(input, ['resort_id', 'reason'])) {
    if (!ids.has(id) || checks.has(id) || !/^[^=+@\s-]/.test(reason)) throw Error('Invalid boundary check: ' + id);
    checks.set(id, reason);
  }
  return checks;
}

function coordinate(lon: string, lat: string, r: Resort): Position {
  const point: Position = [Number(lon), Number(lat)];
  if (![lon, lat].every((s) => /^\d+(\.\d+)?$/.test(s)) || !inside(point, r))
    throw Error('Point outside search window: ' + r.resort_id);
  return point;
}

function checkEvidence(evidence: string, id: string) {
  if (
    !/^https?:\/\/\S+$/i.test(evidence) ||
    !URL.canParse(evidence) ||
    new URL(evidence).username ||
    new URL(evidence).password
  )
    throw Error('Expected a public source URL: ' + id);
}

function coordinates(values: string[], r: Resort): [] | [Position, Position] {
  if (!values.some(Boolean)) return [];
  if (values.length !== 4 || !values.every(Boolean)) throw Error('Upper and base coordinates required: ' + r.resort_id);
  const upper = coordinate(values[0], values[1], r);
  const base = coordinate(values[2], values[3], r);
  if (upper[0] === base[0] && upper[1] === base[1]) throw Error('Duplicate point: ' + r.resort_id);
  return [upper, base];
}

function checkedPair(upper: Endpoint, base: Endpoint, id: string): [Endpoint, Endpoint] {
  if (upper[2] <= base[2]) throw Error('Upper elevation must exceed base elevation: ' + id);
  return [upper, base];
}

function manual(
  r: Resort,
  coords: string[],
  evidence: string,
  excluded: boolean,
  sample: Sample,
  context: TerrainMap,
): Decision {
  const id = r.resort_id;
  checkEvidence(evidence, id);
  const positions = coordinates(coords, r);
  if (excluded) {
    if (positions.length) throw Error('Excluded area has coordinates: ' + id);
    return { method: 'boundary', status: 'excluded', evidence, points: [] };
  }
  if (!positions.length) throw Error('Upper and base coordinates required: ' + id);
  function at(p: Position): Endpoint {
    const height = sample(p);
    if (height === null) throw Error('Missing terrain elevation: ' + id);
    if (context.obstruction(p) === 'water') throw Error('Point in water: ' + id);
    return [...p, height];
  }
  // The reviewer chooses the roles. Never silently swap a reversed pair.
  const points = checkedPair(at(positions[0]), at(positions[1]), id);
  return { method: 'boundary', status: 'verified', points, evidence };
}

function readMaster(input: string) {
  const seen = new Set<string>();
  return rows(input, fields).map((values) => {
    const row = Object.fromEntries(fields.map((k, i) => [k, values[i]]));
    const { resort_id: id, status, method, evidence_url: url } = row;
    if (seen.has(id)) throw Error('Duplicate master resort: ' + id);
    seen.add(id);
    if (
      ![
        'verified/published',
        'estimated/terminals',
        'verified/boundary',
        'excluded/boundary',
        'needs_review/pending',
        'excluded/inactive',
      ].includes(status + '/' + method)
    )
      throw Error('Invalid saved decision: ' + id);
    if (method === 'boundary') checkEvidence(url, id);
    else if (url) throw Error('Unexpected boundary source: ' + id);
    const coords = [row.upper_longitude, row.upper_latitude, row.base_longitude, row.base_latitude];
    return { row, coords };
  });
}

export function validateMaster(data: Catalog, input: string, unmapped: readonly string[] = []) {
  const resorts = new Map(data.resorts.map((r) => [r.resort_id, r]));
  if (!Array.isArray(unmapped)) throw Error('Invalid unmapped resort list');
  for (const id of unmapped) {
    if (!resorts.delete(id)) throw Error('Unknown or duplicate unmapped resort: ' + id);
  }
  const records = readMaster(input);
  if (records.length !== resorts.size) throw Error('Incomplete resort master');
  for (const { row, coords } of records) {
    const { resort_id: id, method, status } = row;
    const r = resorts.get(id);
    if (
      !r ||
      r.name_ja !== row.name_ja ||
      r.prefecture_code !== row.prefecture_code ||
      r.municipality_code !== row.municipality_code ||
      r.source_id !== row.source_id ||
      (method === 'inactive') !== (r.status === 'retired') ||
      Boolean(row.reason.trim()) !== (method === 'pending' || method === 'inactive')
    )
      throw Error('Master does not match catalog: ' + id);
    const positions = coordinates(coords, r);
    if (
      row.point_count !== String(positions.length) ||
      Boolean(positions.length) !== ['estimated', 'verified'].includes(status)
    )
      throw Error('Invalid point count: ' + id);
    const meters = (value: string) => {
      if (!/^-?\d+$/.test(value) || +value < -100 || +value > 4000) throw Error('Invalid elevation: ' + id);
      return +value;
    };
    if (!positions.length && (row.upper_elevation_m || row.base_elevation_m))
      throw Error('Unexpected elevation: ' + id);
    const points: Pair = positions.length
      ? checkedPair(
          [...positions[0], meters(row.upper_elevation_m)],
          [...positions[1], meters(row.base_elevation_m)],
          id,
        )
      : [];
    const saved = published(data, id);
    if (
      (method === 'published' && (!saved.length || JSON.stringify(points) !== JSON.stringify(saved))) ||
      (saved.length && method === 'terminals')
    )
      throw Error('Published point mismatch: ' + id);
  }
  return records.length;
}

export function masterFiles(
  data: Catalog,
  extracted: Extraction,
  sample: Sample,
  context: TerrainMap,
  previous?: string,
  answers?: string,
  committedMaster?: string,
) {
  const byId = new Map(data.resorts.map((r) => [r.resort_id, r]));
  const decisions = new Map(extracted.decisions);
  const ignoredAnswers: string[] = [];
  // Re-sample manual locations only. Estimates and notes are never imported.
  if (previous !== undefined) {
    for (const { row, coords } of readMaster(previous)) {
      if (row.method !== 'boundary') continue;
      const id = row.resort_id;
      if (extracted.unmapped.has(id)) continue;
      const r = byId.get(id);
      if (!r || r.status === 'retired') throw Error('Resolve saved boundary decision: ' + id);
      const saved = manual(r, coords, row.evidence_url, row.status === 'excluded', sample, context);
      if (String(saved.points.length) !== row.point_count) throw Error('Invalid saved point count: ' + id);
      decisions.set(id, saved);
    }
  }
  if (answers !== undefined) {
    const received = rows(answers, columns);
    if (!received.length) throw Error('Empty boundary answers');
    const offered = new Set([...extracted.review.resorts.map((r) => r.id), ...extracted.unmapped]);
    for (const values of received) {
      const [version, id, name, verdict] = values;
      const url = values.at(-2)!,
        memo = values.at(-1)!;
      const r = byId.get(id);
      if (!r || r.name_ja !== name || !offered.delete(id))
        throw Error('Unexpected or duplicate boundary answer: ' + id);
      const base = extracted.review.version;
      if (version !== base && !version.startsWith(base + '-')) throw Error('Different boundary review version');
      if (extracted.unmapped.has(id)) {
        if (version !== base) throw Error('Different boundary review version');
        ignoredAnswers.push(id);
        continue;
      }
      const current = decisions.get(id)!;
      if (verdict === '保留') continue;
      if (verdict !== '確定' && !(verdict === '対象外' && (memo.trim() || current.status === 'excluded')))
        throw Error('Invalid boundary decision: ' + id);
      const next = manual(r, values.slice(4, -2), url, verdict === '対象外', sample, context);
      if (version !== reviewVersion(base, current) && JSON.stringify(current) !== JSON.stringify(next))
        throw Error('Conflicting boundary decisions: ' + id);
      decisions.set(id, next);
    }
  }
  const records = data.resorts
    .filter((r) => !extracted.unmapped.has(r.resort_id))
    .map((r) => {
      const d = decisions.get(r.resort_id)!;
      const { resort_id, name_ja, prefecture_code, municipality_code, source_id } = r;
      const [upper, base] = d.points;
      return {
        resort_id,
        name_ja,
        prefecture_code,
        municipality_code,
        status: d.status,
        method: d.method,
        point_count: d.points.length,
        upper_longitude: upper?.[0],
        upper_latitude: upper?.[1],
        upper_elevation_m: upper?.[2],
        base_longitude: base?.[0],
        base_latitude: base?.[1],
        base_elevation_m: base?.[2],
        source_id,
        evidence_url: d.evidence,
        reason: d.reason,
      };
    });
  const master = csv(records, fields);
  validateMaster(data, master, [...extracted.unmapped]);
  // Compare complete CSV records by permanent ID. Sorting the file, a BOM
  // or CRLF changes should not turn every resort into an uncommitted edit.
  const head = new Map(
    committedMaster === undefined
      ? []
      : readMaster(committedMaster).map(({ row }) => [row.resort_id, JSON.stringify(row)]),
  );
  const committed = new Set(
    readMaster(master)
      .filter(({ row }) => row.point_count !== '0' && head.get(row.resort_id) === JSON.stringify(row))
      .map(({ row }) => row.resort_id),
  );
  const resorts = extracted.review.resorts.map((r) => {
    const d = decisions.get(r.id)!;
    const manualSelection = d.method === 'boundary';
    return {
      ...r,
      status: d.status,
      method: d.method,
      evidence: d.evidence ?? '',
      committed: committed.has(r.id),
      version: reviewVersion(extracted.review.version, d),
      points: manualSelection ? d.points : r.points,
      reason: manualSelection
        ? d.status === 'excluded'
          ? '対象外として登録されています。'
          : '手動で選択した地点です。'
        : r.reason,
    };
  });
  return { master, records, ignoredAnswers, review: { ...extracted.review, resorts } };
}
