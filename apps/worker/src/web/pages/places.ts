import {
  listPlaces,
  nearbySnowPath,
  type Place,
  type PlaceKind,
  placeDirectory,
  placeSources,
} from '@powdercrawl/snow-data/query';
import { areaByName } from '@powdercrawl/snow-data/stations/regions';
import { dataFormat } from '../data-format';
import { type Cell, type Link, type Locale, link, type Page, type PageContext, type Section } from '../model';
import { elevation, originLabel, placeSource } from '../place-format';

function catalog(kind: PlaceKind) {
  return { isBasedOn: placeSources[kind], license: placeSources.license };
}

function placeFacts(lang: Locale, kind: PlaceKind, count: number) {
  const { t } = dataFormat(lang);
  return [
    { label: t('掲載件数', 'Places listed'), value: String(count) },
    { label: t('地点情報', 'Place data'), value: placeSource(lang, { kind }) },
  ];
}

/** The page of a place, once its ID is added. */
function placeHref(lang: Locale) {
  return dataFormat(lang).href(nearbySnowPath) + '?place_id=';
}

/** Each nearby snow page queries D1, so crawlers are asked not to follow the thousands of links to them. */
function placeLink(lang: Locale, place: Place): Link {
  return { ...link(place.name, placeHref(lang) + place.id), nofollow: true };
}

function nameSearch(lang: Locale, kind: PlaceKind): Section {
  const { t, href } = dataFormat(lang);
  return {
    search: { target: kind, query: '' },
    // Markdown offers a link in place of the search box.
    controls: [link(t('名前で探す', 'Search by name'), href(nearbySnowPath))],
  };
}

function prefectureChoice(lang: Locale, kind: PlaceKind, target: (prefecture: string) => string): Section {
  const { t, labels } = dataFormat(lang);
  const regions = new Map<string, Cell[]>();
  for (const { id, regionId, count } of placeDirectory(kind).prefectures) {
    const parts = regions.get(regionId) ?? [];
    if (parts.length) parts.push(' · ');
    parts.push(link(areaByName(id)![lang], target(id)), ' ' + count);
    regions.set(regionId, parts);
  }
  return {
    id: 'areas',
    heading: t('都道府県を選ぶ', 'Choose a prefecture'),
    table: {
      headers: [t('地方', 'Region'), t(labels.prefecture + 'と件数', 'Prefectures and number listed')],
      rows: Array.from(regions, ([id, parts]) => [areaByName(id)![lang], { kind: 'parts', parts }]),
    },
  };
}

export async function skiResortsPage({ lang }: PageContext): Promise<Page> {
  const { t, href } = dataFormat(lang);
  const { total, prefectures } = placeDirectory('ski_resort');
  const nameHeader = t('スキー場', 'Ski resort');
  const detailHeaders = [
    t('市町村', 'Municipality'),
    t('上部の標高', 'Upper elevation'),
    t('山麓の標高', 'Base elevation'),
  ];
  return {
    title: t('スキー場一覧', 'Ski resorts'),
    description: t(
      'スキー場を都道府県別に掲載しています。スキー場を選ぶと、周辺の気象庁観測所の降雪量と積雪深を確認できます。',
      'Ski resorts by prefecture. Choose one to see snowfall and snow depth at nearby JMA stations.',
    ),
    dataset: catalog('ski_resort'),
    dataView: {
      schemaType: 'CollectionPage',
      facts: [
        ...placeFacts(lang, 'ski_resort', total),
        {
          label: t('標高', 'Elevation'),
          value: t(
            'リフトの最高地点と最低地点（推定を含む）',
            'Highest and lowest lift terminals, including estimates',
          ),
        },
      ],
      entryUrl: { label: t('スキー場のページ', 'Ski resort page'), href: placeHref(lang), id: 'place_id' },
    },
    sections: [
      nameSearch(lang, 'ski_resort'),
      prefectureChoice(lang, 'ski_resort', (id) => href('/ski-resorts') + '#' + id),
      ...prefectures.map(({ id }): Section => {
        const bases = listPlaces(lang, 'ski_resort', id, 'base');
        const resorts = listPlaces(lang, 'ski_resort', id).map((upper, i) => ({
          upper,
          details: [upper.locality, elevation(upper), elevation(bases[i])],
        }));
        return {
          id,
          heading: areaByName(id)![lang],
          table: {
            headers: [nameHeader, ...detailHeaders],
            rows: resorts.map(({ upper, details }) => [placeLink(lang, upper), ...details]),
          },
          markdownTable: {
            headers: [nameHeader, 'place_id', ...detailHeaders],
            rows: resorts.map(({ upper, details }) => [upper.name, upper.id, ...details]),
          },
        };
      }),
    ],
  };
}

export async function mountainsPage({ lang }: PageContext): Promise<Page> {
  const { t, href } = dataFormat(lang);
  return {
    title: t('山一覧', 'Mountains'),
    description: t(
      '都道府県を選ぶと、山を標高の高い順に一覧できます。山を選ぶと、周辺の気象庁観測所の降雪量と積雪深を確認できます。',
      'Choose a prefecture to list its mountains from the highest. Choose a mountain to see snowfall and snow depth at nearby JMA stations.',
    ),
    dataset: catalog('mountain'),
    dataView: {
      schemaType: 'CollectionPage',
      facts: placeFacts(lang, 'mountain', placeDirectory('mountain').total),
    },
    sections: [
      nameSearch(lang, 'mountain'),
      {
        ...prefectureChoice(lang, 'mountain', (id) => href('/mountains/' + id)),
        paragraphs: [
          t(
            '県境の山は、またがる都道府県のそれぞれに掲載しています。',
            'A mountain on a border is listed in every prefecture it spans.',
          ),
        ],
      },
    ],
  };
}

/** Lists every mountain on one page, so an AI client need not follow links to read them all. */
export async function prefectureMountainsPage({ lang }: PageContext, prefecture: string): Promise<Page | null> {
  const { t, labels, href } = dataFormat(lang);
  const mountains = listPlaces(lang, 'mountain', prefecture);
  if (!mountains.length) return null;
  const name = areaByName(prefecture)![lang];
  const nameHeader = t('山名', 'Mountain');
  const detailHeaders = [labels.elevation, t('起点', 'Origin'), t('所在地・山域', 'Location')];
  return {
    title: t(name + 'の山', 'Mountains in ' + name),
    description: t(
      name + 'の山を標高の高い順に並べます。山を選ぶと、周辺の気象庁観測所の降雪量と積雪深を確認できます。',
      'Mountains in ' + name + ' from the highest. Choose one to see snowfall and snow depth at nearby JMA stations.',
    ),
    dataset: catalog('mountain'),
    dataView: {
      schemaType: 'CollectionPage',
      facts: placeFacts(lang, 'mountain', mountains.length),
      entryUrl: { label: t('山のページ', 'Mountain page'), href: placeHref(lang), id: 'place_id' },
      navigation: [link(t('都道府県を選ぶ', 'Choose a prefecture'), href('/mountains'))],
    },
    sections: [
      {
        id: 'mountains',
        heading: t('標高の高い順', 'From the highest'),
        paragraphs: [
          t(
            '代表点は山の位置を示す点で、最高地点とは限りません。その標高は地形データから推定しています。',
            'A representative point marks where a mountain is and may not be its highest ground. Its elevation is estimated from terrain data.',
          ),
        ],
        table: {
          headers: [nameHeader, ...detailHeaders],
          rows: mountains.map((place) => [
            placeLink(lang, place),
            elevation(place),
            originLabel(place, lang),
            place.location,
          ]),
        },
        markdownTable: {
          headers: [nameHeader, 'place_id', ...detailHeaders],
          rows: mountains.map((place) => [
            place.name,
            place.id,
            elevation(place),
            originLabel(place, lang),
            // The title already names the prefecture.
            place.locality || '—',
          ]),
        },
      },
    ],
  };
}
