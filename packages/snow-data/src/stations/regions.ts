export type Language = 'ja' | 'en';

type Area = { id: string; ja: string; en: string };
type Prefecture = Area & { regionId: string };

// Directory order runs from Hokkaido to Kyushu and Okinawa, with prefectures in prefecture-code order.
const groups = [
  ['hokkaido', '北海道', 'Hokkaido', '北海道:hokkaido'],
  ['tohoku', '東北地方', 'Tohoku', '青森:aomori 岩手:iwate 宮城:miyagi 秋田:akita 山形:yamagata 福島:fukushima'],
  [
    'kanto',
    '関東地方',
    'Kanto',
    '茨城:ibaraki 栃木:tochigi 群馬:gunma 埼玉:saitama 千葉:chiba 東京:tokyo 神奈川:kanagawa',
  ],
  [
    'chubu',
    '中部地方',
    'Chubu',
    '新潟:niigata 富山:toyama 石川:ishikawa 福井:fukui 山梨:yamanashi 長野:nagano 岐阜:gifu 静岡:shizuoka 愛知:aichi',
  ],
  ['kinki', '近畿地方', 'Kinki', '三重:mie 滋賀:shiga 京都:kyoto 大阪:osaka 兵庫:hyogo 奈良:nara 和歌山:wakayama'],
  ['chugoku', '中国地方', 'Chugoku', '鳥取:tottori 島根:shimane 岡山:okayama 広島:hiroshima 山口:yamaguchi'],
  ['shikoku', '四国地方', 'Shikoku', '徳島:tokushima 香川:kagawa 愛媛:ehime 高知:kochi'],
  [
    'kyushu',
    '九州・沖縄地方',
    'Kyushu and Okinawa',
    '福岡:fukuoka 佐賀:saga 長崎:nagasaki 熊本:kumamoto 大分:oita 宮崎:miyazaki 鹿児島:kagoshima 沖縄:okinawa',
  ],
] as const;

const regions = new Map<string, Area>();
export const prefectures = new Map<string, Prefecture>();
const aliases = new Map<string, Area>();
for (const [regionId, ja, en, members] of groups) {
  const region = { id: regionId, ja, en };
  regions.set(regionId, region);
  for (const name of [regionId, ja, ja.replace(/地方$/, ''), en.toLowerCase()]) aliases.set(name, region);
  for (const member of members.split(' ')) {
    const [base, id] = member.split(':');
    const full =
      base === '北海道' ? base : base + (id === 'tokyo' ? '都' : ['osaka', 'kyoto'].includes(id) ? '府' : '県');
    const pref = { id, ja: full, en: id[0].toUpperCase() + id.slice(1), regionId };
    prefectures.set(base, pref);
    for (const name of [id, base, full]) aliases.set(name, pref);
  }
}
for (const name of ['九州', '九州地方']) aliases.set(name, regions.get('kyushu')!);
for (const name of ['関西', '関西地方', 'kansai']) aliases.set(name, regions.get('kinki')!);

export function areaByName(name: string): Area | undefined {
  return aliases.get(name.trim().normalize('NFKC').toLowerCase());
}

export function orderedRegionLists<T extends { id: string }>(areas: readonly T[]) {
  const byId = new Map(areas.map((area) => [area.id, area]));
  const listed = (definitions: Iterable<Area>) =>
    Array.from(definitions, (area) => byId.get(area.id)).filter((area) => area !== undefined);
  return { regions: listed(regions.values()), prefectures: listed(prefectures.values()) };
}

export function areaSearchNames(id: string): string[] {
  return [...aliases].filter(([, area]) => area.id === id).map(([name]) => name);
}
