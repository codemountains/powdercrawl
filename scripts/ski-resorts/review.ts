import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { parse } from 'csv-parse/sync';
import type { Catalog, Resort } from './catalog.ts';
import { checksum } from './gsi.ts';
import { matchRoutes, type Position } from './match.ts';
import { canRegisterLift, inside, type Observation, unmappedResorts } from './survey.ts';

// JIS X 0401 codes start at 01.
const prefectures = (
  '北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 埼玉県 千葉県 東京都 神奈川県 ' +
  '新潟県 富山県 石川県 福井県 山梨県 長野県 岐阜県 静岡県 愛知県 三重県 滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 ' +
  '鳥取県 島根県 岡山県 広島県 山口県 徳島県 香川県 愛媛県 高知県 福岡県 佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県'
).split(' ');

type Terminal = [...Position, number | null];
type ReviewLine = [id: string, path: Position[], low: Terminal, high: Terminal, warning: string];

function line(o: Observation, names: Map<string, string>, resort: Resort): ReviewLine {
  const a: Terminal = [...o.coordinates[0], o.start_m];
  const b: Terminal = [...o.coordinates.at(-1)!, o.end_m];
  const others = o.resorts.filter((id) => id !== resort.resort_id).map((id) => names.get(id));
  const warnings = [
    o.incomplete && '線が不完全',
    o.suspended && '休止情報',
    o.start_m === null || o.end_m === null ? '標高不明' : o.start_m === o.end_m && '同標高',
    others.length && '重複範囲 ' + others.join('・'),
  ].filter(Boolean);
  const reverse = (a[2] ?? -Infinity) > (b[2] ?? -Infinity);
  return [o.id, o.coordinates, reverse ? b : a, reverse ? a : b, warnings.join(' / ')];
}

// Hints for a human reviewer only. Publication still goes through generate().
function hints(r: Resort, observations: Observation[], assigned: boolean) {
  const hold = (category: string, reason: string) => ({ category, reason, up: '', down: '' });
  if (r.status === 'suspended' || r.status === 'retired') return hold('休止情報', '再開の告知と対象シーズンを確認');
  if (assigned) return hold('登録済み', '登録済みの設備・手動補正と今回の差分を確認');
  if (observations.some((o) => o.resorts.length > 1)) return hold('隣接施設', '各施設のリフトと連絡線を区別');
  if (!observations.every(canRegisterLift)) return hold('設備要確認', '線の欠落・休止・標高不明などを確認');
  if (observations.some((o) => !o.coordinates.every((p) => inside(p, r))))
    return hold('範囲外', '探索範囲外に伸びる線の帰属を確認');
  if (matchRoutes(observations, observations).some((m) => m.status !== 'matched'))
    return hold('近接索道', '並行する索道や分割された線を公式図と照合');
  if (/ロープウェ[ーイ]/.test(r.name_ja)) return hold('設備用途', '観光・アクセス専用の設備を確認');
  const ends = observations
    .flatMap((o) => [o.start_m, o.end_m].map((m) => ({ id: o.id, m })))
    .sort((a, b) => a.m - b.m);
  const lo = ends[0],
    hi = ends.at(-1)!;
  if (lo.m === ends[1].m || hi.m === ends.at(-2)!.m)
    return hold('同標高', '標高が同じ候補が複数。利用する乗降場を確認');
  if ((r.upper_m !== null && Math.abs(hi.m - r.upper_m) > 30) || (r.base_m !== null && Math.abs(lo.m - r.base_m) > 30))
    return hold('標高差', '参考値との差が30m超。コース端と乗降場の位置を確認');
  return {
    category: '端点候補',
    reason: '公式図と本数・位置を照合。観光用や休止中の設備を除き、地図にないリフトも確認',
    up: hi.id,
    down: lo.id,
  };
}

export function resortDetails(data: Catalog) {
  const cities: Record<string, string> = JSON.parse(
    readFileSync(new URL('../../data/ski-resorts/municipalities.json', import.meta.url), 'utf8'),
  );
  const sources = new Map(data.sources.map((s) => [s.source_id, s.url]));
  return (r: Resort) => ({
    id: r.resort_id,
    prefecture: prefectures[Number(r.prefecture_code) - 1],
    municipality: cities[r.municipality_code] ?? '',
    code: r.municipality_code,
    name: r.name_ja,
    src: sources.get(r.source_id)!,
  });
}

export function reviewData(data: Catalog, observations: Observation[], reviewIds: Set<string>, mapVersion: string) {
  const unmapped = unmappedResorts(data.resorts, observations);
  const describe = resortDetails(data);
  const names = new Map(data.resorts.map((r) => [r.resort_id, r.name_ja]));
  const sources = new Map(data.sources.map((s) => [s.source_id, s.url]));
  const assigned = new Set([...data.links, ...data.overrides, ...data.published].map((r) => r.resort_id));
  const resorts = data.resorts
    .filter((r) => reviewIds.has(r.resort_id) && !unmapped.has(r.resort_id))
    .map((r) => {
      const id = r.resort_id;
      const routes = observations.filter((o) => o.resorts.includes(id)).sort((a, b) => a.id.localeCompare(b.id));
      const extra = data.links.find((l) => l.resort_id === id && l.source_id !== r.source_id);
      return {
        ...describe(r),
        more: extra ? sources.get(extra.source_id)! : '',
        map:
          'https://maps.gsi.go.jp/#14/' +
          ((r.south + r.north) / 2).toFixed(6) +
          '/' +
          ((r.west + r.east) / 2).toFixed(6) +
          '/',
        ref: [r.upper_m, r.base_m],
        lines: routes.map((o) => line(o, names, r)),
        ...hints(r, routes, assigned.has(id)),
      };
    });
  // Start with the simplest comparisons. The order of lines within a resort is stable.
  resorts.sort((a, b) => Number(!a.up) - Number(!b.up) || a.lines.length - b.lines.length || a.id.localeCompare(b.id));
  return { version: 'v1-' + checksum(JSON.stringify([mapVersion, resorts])).slice(0, 16), resorts, columns, verdicts };
}
type Review = ReturnType<typeof reviewData>;

export function reviewPage(review: Review) {
  return offlinePage('review', review);
}

export function offlinePage(folder: 'review' | 'boundaries', payload: object) {
  const asset = (name: string, dir = folder) => readFileSync(new URL('./' + dir + '/' + name, import.meta.url), 'utf8');
  const parts: Record<string, string> = {
    '/*__CSS__*/': asset('style.css', 'review') + (folder === 'boundaries' ? '\n' + asset('style.css') : ''),
    '"__PAYLOAD__"': JSON.stringify(payload).replaceAll('<', '\\u003c'),
    __CLIENT__: asset('client.js'),
  };
  return asset('index.html').replace(/\/\*__CSS__\*\/|"__PAYLOAD__"|__CLIENT__/g, (key) => parts[key]);
}

export const columns = [
  '版',
  '施設ID',
  '都道府県',
  '施設名',
  '判定',
  '上部の線番号',
  '山麓の線番号',
  '上部の観測ID',
  '山麓の観測ID',
  '根拠URL',
  'メモ',
];
export const verdicts = ['候補どおり', '修正あり', '保留', '休止・廃止', '重複・統合'];

// Treat returned files as input, never as instructions to edit the catalog.
export function validateAnswers(review: Review, input: string) {
  const [header, ...rows]: string[][] = parse(input, { bom: true, skip_empty_lines: true });
  if (!rows.length || !header || header.length !== columns.length || header.some((key, i) => key !== columns[i]))
    throw Error('Expected a nonempty review CSV with the original columns');
  const remaining = new Map(review.resorts.map((r) => [r.id, r]));
  for (const [index, row] of rows.entries()) {
    const [version, id, prefecture, name, verdict, upper, base, up, down, url] = row;
    const r = remaining.get(id);
    const fail = (reason: string) => new Error('Review row ' + (index + 2) + ': ' + reason);
    if (version !== review.version) throw fail('different review version');
    if (!r || r.prefecture !== prefecture || r.name !== name) throw fail('unknown, duplicate or inconsistent resort');
    remaining.delete(id);
    if (!verdicts.includes(verdict)) throw fail('unknown decision');
    if (url && !(URL.canParse(url) && ['https:', 'http:'].includes(new URL(url).protocol)))
      throw fail('expected an HTTP or HTTPS source');
    for (const [n, obs] of [
      [upper, up],
      [base, down],
    ]) {
      if (!n && !obs) continue;
      if (!/^[1-9]\d*$/.test(n) || r.lines[Number(n) - 1]?.[0] !== obs) throw fail('line and observation do not match');
    }
    if (verdict === '候補どおり' && (!up || !down || r.up !== up || r.down !== down))
      throw fail('endpoints do not match the proposed pair');
  }
  return rows.length;
}
