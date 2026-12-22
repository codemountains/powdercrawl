import { URL } from 'node:url';
import { parse } from 'csv-parse/sync';
import { bounds, type Catalog, csv, type Resort } from './catalog.ts';
import { type Endpoint, selectEndpoints } from './endpoints.ts';
import { type Bounds, checksum } from './gsi.ts';
import { distance, type Position } from './match.ts';
import { resortDetails } from './review.ts';
import { hasTerrainProfile, inside, type Observation, oneNetwork } from './survey.ts';
import type { TerrainMap } from './terrain-map.ts';

type Sample = (p: Position) => number | null;
type Decision = {
  status: 'verified' | 'estimated' | 'needs_review' | 'excluded';
  method: 'published' | 'registered' | 'terminals' | 'boundary' | 'pending' | 'inactive';
  points: Endpoint[];
  reason?: string;
  evidence?: string;
};

const slots = [1, 2, 3, 4];
const columns = [
  '版',
  '施設ID',
  '施設名',
  '判定',
  ...slots.flatMap((i) => ['地点' + i + '経度', '地点' + i + '緯度']),
  '根拠URL',
  'メモ',
];
const fields = [
  'resort_id',
  'name_ja',
  'prefecture_code',
  'municipality_code',
  'status',
  'method',
  'point_count',
  ...slots.flatMap((i) => ['longitude', 'latitude', 'elevation_m'].map((k) => 'point_' + i + '_' + k)),
  'source_id',
  'evidence_url',
  'reason',
];

function published(data: Catalog, id: string): Endpoint[] {
  const fixed: Endpoint[] = data.published
    .filter((p) => p.resort_id === id && !p.area_id)
    .map((p) => [p.longitude, p.latitude, p.elevation_m]);
  if (!fixed.length) return [];
  const skiing = new Set(data.links.filter((l) => l.resort_id === id && l.role === 'ski').map((l) => l.lift_id));
  const candidates: Endpoint[] = [];
  for (const lift of data.lifts) {
    if (!skiing.has(lift.id) || lift.properties.status !== 'active') continue;
    const path = lift.geometry.coordinates;
    candidates.push([...path[0], lift.properties.start_m], [...path.at(-1)!, lift.properties.end_m]);
  }
  return selectEndpoints(candidates, fixed);
}

// Use only complete routes contained by a single search window. A line
// crossing a neighbouring window cannot supply a point in that overlap.
// This is a geographic estimate, independent of whether a lift is running.
function terminals(r: Resort, routes: Observation[], neighbors: Resort[], map: TerrainMap) {
  const eligible: Observation[] = [];
  const candidates: Endpoint[] = [];
  for (const o of routes) {
    if (!hasTerrainProfile(o) || !o.coordinates.every((p) => inside(p, r))) continue;
    const others = neighbors.filter((other) => o.resorts.includes(other.resort_id));
    if (others.some((other) => o.coordinates.every((p) => inside(p, other)))) continue;
    const ends: [Position, number][] = [
      [o.coordinates[0], o.start_m],
      [o.coordinates.at(-1)!, o.end_m],
    ];
    let kept = false;
    for (const [p, z] of ends) {
      if (others.some((other) => inside(p, other))) continue;
      if ((r.upper_m !== null && z > r.upper_m + 30) || (r.base_m !== null && z < r.base_m - 30)) continue;
      // A terminal may be in a station building. Water is not a plausible site.
      if (map.obstruction(p) === 'water') continue;
      candidates.push([...p, z]);
      kept = true;
    }
    if (kept) eligible.push(o);
  }
  const points = selectEndpoints(candidates);
  let reason = '';
  if (!routes.length) reason = '地図に索道がありません。公式図や航空写真で滑走エリアを特定してください。';
  else if (!points.length)
    reason = 'この施設だけに属する索道末端を特定できません。滑走エリア内の地点を指定してください。';
  else if (r.upper_m !== null && r.base_m !== null && points[0][2] - points.at(-1)![2] < (r.upper_m - r.base_m) / 2)
    reason = '近隣と重なる地点などを外すと、登録標高差の半分に届きません。対象となる索道の範囲を確認してください。';
  else if (!oneNetwork(eligible.map((o) => o.coordinates)))
    reason = '離れた索道群があります。同じ施設の滑走エリアか確認してください。';
  else if (/ロープウェ[イー]/.test(r.name_ja))
    reason = 'ロープウェイの上下の駅が滑走エリアに含まれるか確認してください。';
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
    else if (saved.length > 2) decisions.set(id, { status: 'estimated', method: 'registered', points: saved });
    else if (saved.length) decisions.set(id, { status: 'verified', method: 'published', points: saved });
    else decisions.set(id, { status: 'estimated', method: 'terminals', points: result.points });
    resorts.push({
      ...describe(r),
      bounds: box,
      reason: reason || (saved.length ? '登録済みの索道と確認済みの地点です。' : '索道末端から自動選定した候補です。'),
      lines: routes.map((o) => o.coordinates),
      points: caution ? [] : result.points,
      marks: context.marks?.(box) ?? [],
    });
  }
  // Both initial filters open the same data. Only a change to that data
  // should invalidate an outstanding review.
  const version = 'boundary-v3-' + checksum(JSON.stringify([snapshot, resorts])).slice(0, 16);
  return { decisions, review: { version, columns, resorts, all } };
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

function coordinates(values: string[], r: Resort) {
  const points: Position[] = [];
  for (let i = 0; i < values.length; i += 2) {
    if (!values[i] && !values[i + 1]) continue;
    const p = coordinate(values[i], values[i + 1], r);
    if (points.length !== i / 2 || points.some(([x, y]) => x === p[0] && y === p[1]))
      throw Error('Duplicate or skipped point: ' + r.resort_id);
    points.push(p);
  }
  return points;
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
  if (!positions.length) throw Error('No confirmed location: ' + id);
  const points = positions.map((p): Endpoint => {
    const height = sample(p);
    if (height === null) throw Error('Missing terrain elevation: ' + id);
    if (context.obstruction(p) === 'water') throw Error('Point in water: ' + id);
    return [...p, height];
  });
  // Preserve even closely spaced points that the reviewer explicitly chose.
  return { method: 'boundary', status: 'verified', points: selectEndpoints([], points), evidence };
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
        'estimated/registered',
        'verified/boundary',
        'excluded/boundary',
        'needs_review/pending',
        'excluded/inactive',
      ].includes(status + '/' + method)
    )
      throw Error('Invalid saved decision: ' + id);
    if (method === 'boundary') checkEvidence(url, id);
    else if (url) throw Error('Unexpected boundary source: ' + id);
    const coords = slots.flatMap((i) => [row['point_' + i + '_longitude'], row['point_' + i + '_latitude']]);
    return { row, coords };
  });
}

export function validateMaster(data: Catalog, input: string) {
  const resorts = new Map(data.resorts.map((r) => [r.resort_id, r]));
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
    const points: Endpoint[] = [];
    for (const i of slots) {
      const z = row['point_' + i + '_elevation_m'];
      const p = positions[i - 1];
      if (!p && !z) continue;
      if (!p || !/^-?\d+$/.test(z) || +z < -100 || +z > 4000 || (i > 1 && +z > points[i - 2][2]))
        throw Error('Invalid elevation: ' + id);
      points.push([...p, +z]);
    }
    const saved = published(data, id);
    if (
      ((method === 'published' || method === 'registered') &&
        (!saved.length ||
          (method === 'registered') !== saved.length > 2 ||
          JSON.stringify(points) !== JSON.stringify(saved))) ||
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
  // Re-sample manual locations only. Estimates and notes are never imported.
  if (previous !== undefined) {
    for (const { row, coords } of readMaster(previous)) {
      if (row.method !== 'boundary') continue;
      const id = row.resort_id;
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
    const offered = new Set(extracted.review.resorts.map((r) => r.id));
    for (const values of received) {
      const [version, id, name, verdict] = values;
      const url = values.at(-2)!,
        memo = values.at(-1)!;
      const r = byId.get(id);
      if (!r || r.name_ja !== name || !offered.delete(id))
        throw Error('Unexpected or duplicate boundary answer: ' + id);
      const current = decisions.get(id)!;
      const base = extracted.review.version;
      if (version !== base && !version.startsWith(base + '-')) throw Error('Different boundary review version');
      if (verdict === '保留') continue;
      if (verdict !== '確定' && !(verdict === '対象外' && (memo.trim() || current.status === 'excluded')))
        throw Error('Invalid boundary decision: ' + id);
      const next = manual(r, values.slice(4, -2), url, verdict === '対象外', sample, context);
      if (version !== reviewVersion(base, current) && JSON.stringify(current) !== JSON.stringify(next))
        throw Error('Conflicting boundary decisions: ' + id);
      decisions.set(id, next);
    }
  }
  const records = data.resorts.map((r) => {
    const d = decisions.get(r.resort_id)!;
    const { resort_id, name_ja, prefecture_code, municipality_code, source_id } = r;
    const points: Record<string, number> = {};
    d.points.forEach(([x, y, z], j) => {
      const prefix = 'point_' + (j + 1) + '_';
      points[prefix + 'longitude'] = x;
      points[prefix + 'latitude'] = y;
      points[prefix + 'elevation_m'] = z;
    });
    return {
      resort_id,
      name_ja,
      prefecture_code,
      municipality_code,
      status: d.status,
      method: d.method,
      point_count: d.points.length,
      ...points,
      source_id,
      evidence_url: d.evidence,
      reason: d.reason,
    };
  });
  const master = csv(records, fields);
  validateMaster(data, master);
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
  return { master, records, review: { ...extracted.review, resorts } };
}
