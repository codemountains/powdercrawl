export type Language = 'ja' | 'en';

type Area = { id: string; ja: string; en: string };
type Prefecture = Area & { regionId: string };
type MultiPrefectureArea = Area & { prefectureIds: readonly string[] };

/** An area as list_regions reports it. */
export type AreaListing = Readonly<{
  id: string;
  type: 'region' | 'prefecture' | 'multi_prefecture';
  name: string;
  nameEn: string;
  kana: string;
  regionId?: string;
  prefectureIds?: readonly string[];
}>;

// Directory order runs from Hokkaido to Kyushu and Okinawa, with prefectures in prefecture-code order.
// Each region gives its reading and lists its prefectures as name:slug:reading.
const groups = [
  ['hokkaido', '北海道', 'Hokkaido', 'ほっかいどう', '北海道:hokkaido:ほっかいどう'],
  [
    'tohoku',
    '東北地方',
    'Tohoku',
    'とうほく',
    '青森:aomori:あおもり 岩手:iwate:いわて 宮城:miyagi:みやぎ 秋田:akita:あきた 山形:yamagata:やまがた 福島:fukushima:ふくしま',
  ],
  [
    'kanto',
    '関東地方',
    'Kanto',
    'かんとう',
    '茨城:ibaraki:いばらき 栃木:tochigi:とちぎ 群馬:gunma:ぐんま 埼玉:saitama:さいたま 千葉:chiba:ちば 東京:tokyo:とうきょう 神奈川:kanagawa:かながわ',
  ],
  [
    'chubu',
    '中部地方',
    'Chubu',
    'ちゅうぶ',
    '新潟:niigata:にいがた 富山:toyama:とやま 石川:ishikawa:いしかわ 福井:fukui:ふくい 山梨:yamanashi:やまなし 長野:nagano:ながの 岐阜:gifu:ぎふ 静岡:shizuoka:しずおか 愛知:aichi:あいち',
  ],
  [
    'kinki',
    '近畿地方',
    'Kinki',
    'きんき',
    '三重:mie:みえ 滋賀:shiga:しが 京都:kyoto:きょうと 大阪:osaka:おおさか 兵庫:hyogo:ひょうご 奈良:nara:なら 和歌山:wakayama:わかやま',
  ],
  [
    'chugoku',
    '中国地方',
    'Chugoku',
    'ちゅうごく',
    '鳥取:tottori:とっとり 島根:shimane:しまね 岡山:okayama:おかやま 広島:hiroshima:ひろしま 山口:yamaguchi:やまぐち',
  ],
  [
    'shikoku',
    '四国地方',
    'Shikoku',
    'しこく',
    '徳島:tokushima:とくしま 香川:kagawa:かがわ 愛媛:ehime:えひめ 高知:kochi:こうち',
  ],
  [
    'kyushu',
    '九州・沖縄地方',
    'Kyushu and Okinawa',
    'きゅうしゅう・おきなわ',
    '福岡:fukuoka:ふくおか 佐賀:saga:さが 長崎:nagasaki:ながさき 熊本:kumamoto:くまもと 大分:oita:おおいた 宮崎:miyazaki:みやざき 鹿児島:kagoshima:かごしま 沖縄:okinawa:おきなわ',
  ],
] as const;

const multiPrefectureGroups = [
  ['hokuriku', '北陸', 'Hokuriku', 'ほくりく', 'niigata toyama ishikawa fukui'],
  ['hokuriku-3', '北陸3県', 'Hokuriku (three prefectures)', 'ほくりくさんけん', 'toyama ishikawa fukui'],
  ['koshin', '甲信', 'Koshin', 'こうしん', 'yamanashi nagano'],
  ['shinetsu', '信越', 'Shinetsu', 'しんえつ', 'nagano niigata'],
  ['koshinetsu', '甲信越', 'Koshinetsu', 'こうしんえつ', 'yamanashi nagano niigata'],
  [
    'kanto-koshin',
    '関東甲信',
    'Kanto-Koshin',
    'かんとうこうしん',
    'ibaraki tochigi gunma saitama chiba tokyo kanagawa yamanashi nagano',
  ],
  ['tokai', '東海', 'Tokai', 'とうかい', 'gifu shizuoka aichi mie'],
] as const;

/**
 * Folds the differences a region argument may carry: width, case, Latin diacritics (Tōhoku),
 * katakana against hiragana, and spaces, hyphens or underscores between words.
 */
export function normalizeAreaInput(input: string) {
  return input
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) - 0x60))
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

const katakana = (text: string) =>
  text.replace(/[ぁ-ゖ]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 0x60));

const regions = new Map<string, Area>();
export const prefectures = new Map<string, Prefecture>();
const multiPrefectureAreas = new Map<string, MultiPrefectureArea>();
// Station search indexes these names, and search_stations matches a query against them.
const aliases = new Map<string, Area>();
// Readings and English spellings that a region argument also accepts.
const spellings: Array<[string, Area]> = [];
// Normalized names that an unresolved region argument is compared with.
const suggestionNames = new Map<Area, string[]>();
const regionListings: AreaListing[] = [];
const multiPrefectureListings: AreaListing[] = [];
const prefectureListings: AreaListing[] = [];

for (const [regionId, ja, en, reading, members] of groups) {
  const region = { id: regionId, ja, en };
  const short = ja.replace(/地方$/, '');
  const fullReading = reading + (short === ja ? '' : 'ちほう');
  const prefectureIds: string[] = [];
  regions.set(regionId, region);
  regionListings.push({
    id: regionId,
    type: 'region',
    name: ja,
    nameEn: en,
    kana: katakana(fullReading),
    prefectureIds,
  });
  for (const name of [regionId, ja, short, en.toLowerCase()]) aliases.set(name, region);
  for (const name of [reading, fullReading, regionId + ' region', en + ' region']) spellings.push([name, region]);
  suggestionNames.set(region, [regionId, ja, short, en, reading].map(normalizeAreaInput));
  for (const member of members.split(' ')) {
    const [base, id, kana] = member.split(':');
    const [suffix, suffixKana, suffixEn] =
      base === '北海道'
        ? ['', '', '']
        : id === 'tokyo'
          ? ['都', 'と', 'to']
          : id === 'osaka' || id === 'kyoto'
            ? ['府', 'ふ', 'fu']
            : ['県', 'けん', 'ken'];
    const full = base + suffix;
    const pref = { id, ja: full, en: id[0].toUpperCase() + id.slice(1), regionId };
    prefectures.set(base, pref);
    prefectureIds.push(id);
    prefectureListings.push({
      id,
      type: 'prefecture',
      name: full,
      nameEn: pref.en,
      kana: katakana(kana + suffixKana),
      regionId,
    });
    for (const name of [id, base, full]) aliases.set(name, pref);
    for (const name of [kana, kana + suffixKana, id + ' prefecture', suffixEn && id + ' ' + suffixEn]) {
      if (name) spellings.push([name, pref]);
    }
    suggestionNames.set(pref, [id, base, full, kana].map(normalizeAreaInput));
  }
}
const kyushu = regions.get('kyushu')!;
const kinki = regions.get('kinki')!;
for (const name of ['九州', '九州地方']) aliases.set(name, kyushu);
for (const name of ['関西', '関西地方', 'kansai']) aliases.set(name, kinki);
for (const name of [
  'きゅうしゅう',
  'きゅうしゅうちほう',
  '九州沖縄',
  '九州沖縄地方',
  'きゅうしゅうおきなわ',
  'kyushu okinawa',
]) {
  spellings.push([name, kyushu]);
}
for (const name of ['かんさい', 'かんさいちほう', 'kansai region']) spellings.push([name, kinki]);
suggestionNames.get(kyushu)!.push('九州', 'きゅうしゅう');
suggestionNames.get(kinki)!.push('関西', 'kansai', 'かんさい');

for (const [id, ja, en, reading, members] of multiPrefectureGroups) {
  const prefectureIds = members.split(' ');
  const area = { id, ja, en, prefectureIds };
  multiPrefectureAreas.set(id, area);
  multiPrefectureListings.push({
    id,
    type: 'multi_prefecture',
    name: ja,
    nameEn: en,
    kana: katakana(reading),
    prefectureIds,
  });
  const names = [id, ja, en.toLowerCase()];
  const variants: string[] = [reading];
  if (id === 'hokuriku-3') {
    names.push('北陸三県');
    variants.push('hokuriku 3 prefectures', 'hokuriku three prefectures');
  } else {
    names.push(ja + '地方');
    variants.push(reading + 'ちほう', en + ' region');
  }
  if (id === 'hokuriku') {
    names.push('北陸4県', '北陸四県');
    variants.push('ほくりくよんけん', 'hokuriku 4 prefectures', 'hokuriku four prefectures');
  }
  if (id === 'kanto-koshin') variants.push('kantokoshin');
  for (const name of names) aliases.set(name, area);
  for (const name of variants) spellings.push([name, area]);
  suggestionNames.set(area, [...names, ...variants].map(normalizeAreaInput));
}

// Aliases win over spellings, and a prefecture over its region of the same name (Hokkaido).
const inputs = new Map<string, Area>();
for (const [name, area] of [...spellings, ...aliases]) inputs.set(normalizeAreaInput(name), area);

// list_regions returns these objects on every call, so no caller may change them.
for (const listing of [...regionListings, ...multiPrefectureListings, ...prefectureListings]) {
  if (listing.prefectureIds) Object.freeze(listing.prefectureIds);
  Object.freeze(listing);
}

/** Region slugs in directory order. */
export const regionIds: readonly string[] = Object.freeze([...regions.keys()]);
export const multiPrefectureAreaIds: readonly string[] = Object.freeze([...multiPrefectureAreas.keys()]);

export function multiPrefectureArea(id: string) {
  return multiPrefectureAreas.get(id);
}

/** All directory entries that include stations in this prefecture, counting Hokkaido only once. */
export function stationAreaIds(regionId: string, prefectureId: string) {
  const ids = new Set([regionId, prefectureId]);
  for (const area of multiPrefectureAreas.values()) {
    if (area.prefectureIds.includes(prefectureId)) ids.add(area.id);
  }
  return ids;
}

export function areaByName(name: string): Area | undefined {
  return aliases.get(name.trim().normalize('NFKC').toLowerCase());
}

/** Resolves a region argument from an alias, reading or English spelling, ignoring width, case and diacritics. */
export function areaByInput(input: string): Area | undefined {
  return inputs.get(normalizeAreaInput(input));
}

export function orderedRegionLists<T extends { id: string }>(areas: readonly T[]) {
  const byId = new Map(areas.map((area) => [area.id, area]));
  const listed = (definitions: Iterable<Area>) =>
    Array.from(definitions, (area) => byId.get(area.id)).filter((area) => area !== undefined);
  return {
    regions: listed(regions.values()),
    multiPrefectureAreas: listed(multiPrefectureAreas.values()),
    prefectures: listed(prefectures.values()),
  };
}

export function areaSearchNames(id: string): string[] {
  return [...aliases].filter(([, area]) => area.id === id).map(([name]) => name);
}

/** Every supported area, grouped as in the directory. */
export function areaDirectory(): AreaListing[] {
  return [...regionListings, ...multiPrefectureListings, ...prefectureListings];
}

/** Region slugs with the slugs of their prefectures, such as "tohoku: aomori, iwate, …". */
export function areaOutline() {
  return [...regionListings, ...multiPrefectureListings]
    .map(({ id, prefectureIds = [] }) =>
      prefectureIds.length === 1 && prefectureIds[0] === id ? id : id + ': ' + prefectureIds.join(', '),
    )
    .join('; ');
}

function editDistance(a: string, b: string) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

/**
 * Suggest names that start or end the input, then names sharing part of it, then romanized
 * names within one or two typing errors.
 */
export function areaSuggestions(input: string, max = 8): Area[] {
  const text = normalizeAreaInput(input);
  const found = new Map<string, Area>();
  const add = (area: Area) => {
    if (found.size < max && !found.has(area.id)) found.set(area.id, area);
  };
  if (!text) return [...found.values()];
  const tests = [
    (name: string) => name.startsWith(text) || text.startsWith(name),
    (name: string) => (text.length >= 2 && name.includes(text)) || (name.length >= 2 && text.includes(name)),
  ];
  if (/^[a-z ]+$/.test(text)) {
    tests.push(
      (name) =>
        /^[a-z]+$/.test(name) &&
        Math.abs(name.length - text.length) <= 2 &&
        editDistance(text, name) <= (Math.max(name.length, text.length) <= 5 ? 1 : 2),
    );
  }
  for (const test of tests) {
    for (const [area, names] of suggestionNames) if (names.some(test)) add(area);
  }
  return [...found.values()];
}
