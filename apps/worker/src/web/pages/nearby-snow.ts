import {
  type NearbySnowResult,
  nearbySnowPath,
  type PlaceKind,
  placeKinds,
  placePageSize,
  type SnowPlace,
  snowfallHours,
} from '@powdercrawl/snow-data/query';
import { avalanchePath, destinationUrl } from '../../avalanche/service';
import { dataFormat, schema } from '../data-format';
import { forecastPointLinks, type Link, type Locale, link, type Page, type PageContext, type Section } from '../model';
import { elevation, originLabel, placeSource } from '../place-format';
import { numericParam, snowfallPeriodParam } from './params';

function change(url: string, param: string, value: string | number) {
  const target = new URL(url);
  target.searchParams.set(param, String(value));
  return target.href;
}

function candidates(lang: Locale, result: NearbySnowResult): Section {
  const { t, labels } = dataFormat(lang);
  const { candidates, candidateTotal, offset, url } = result;
  const end = offset + candidates.length;
  const heading = t('目的地を選択', 'Choose a destination');
  if (!candidates.length) {
    return {
      heading,
      paragraphs: [t('これ以上の候補はありません。', 'There are no more matches.')],
      links: [link(t('最初の候補に戻る', 'Back to the first matches'), change(url, 'offset', 0))],
    };
  }
  const links: Link[] = [];
  if (offset > 0)
    links.push(link(t('前の候補', 'Previous matches'), change(url, 'offset', Math.max(0, offset - placePageSize))));
  if (end < candidateTotal) links.push(link(t('次の候補', 'Next matches'), change(url, 'offset', end)));
  return {
    heading,
    paragraphs: [
      candidateTotal === 1
        ? t('候補は1件です。', 'One match.')
        : t(
            `全${candidateTotal}件中 ${offset + 1}〜${end}件`,
            `Showing ${offset + 1}–${end} of ${candidateTotal} matches.`,
          ),
    ],
    links,
    table: {
      headers: [
        t('名称', 'Name'),
        t('種別', 'Type'),
        t('所在地・山域', 'Location'),
        t('起点', 'Origin'),
        labels.elevation,
        t('緯度・経度', 'Latitude, longitude'),
      ],
      rows: candidates.map((place) => [
        { kind: 'annotated', value: link(place.name, place.url), note: place.id },
        place.kind === 'mountain' ? t('山岳', 'Mountain') : t('スキー場', 'Ski resort'),
        place.location,
        originLabel(place, lang),
        elevation(place),
        place.latitude + ', ' + place.longitude,
      ]),
    },
  };
}

function searchPage(lang: Locale, result?: NearbySnowResult, kind?: PlaceKind): Page {
  const { t, href } = dataFormat(lang);
  const query = result?.query ?? '';
  const search = (label: string, q: string) => link(label, href(nearbySnowPath) + '?' + new URLSearchParams({ q }));
  return {
    title:
      kind === 'mountain'
        ? t('山から雪を探す', 'Snow near mountains')
        : kind === 'ski_resort'
          ? t('スキー場から雪を探す', 'Snow near ski resorts')
          : t('山・スキー場から雪を探す', 'Snow near mountains and ski resorts'),
    description:
      result?.status === 'not_found'
        ? t(
            '該当する地点が見つかりません。名前の一部で検索してみてください。',
            'No matching destination. Try part of the name.',
          )
        : t(
            '目的地を選ぶと、周辺の気象庁観測所で記録した降雪量と積雪深を確認できます。',
            'Choose a destination to see snowfall and snow depth at nearby JMA stations.',
          ),
    dataView: {
      schemaType: 'CollectionPage',
      facts: [
        ...(query ? [{ label: t('検索語', 'Search term'), value: query }] : []),
        { label: t('地点情報', 'Place data'), value: placeSource(lang) },
      ],
    },
    sections: [
      {
        search: { target: kind ?? 'place', query },
        links: [
          ...(kind === 'mountain' ? [] : [link(t('スキー場一覧', 'Ski resorts'), href('/ski-resorts'))]),
          ...(kind === 'ski_resort' ? [] : [link(t('山一覧', 'Mountains'), href('/mountains'))]),
          ...(kind ? [search(t('山とスキー場の両方から探す', 'Search both mountains and ski resorts'), query)] : []),
          ...(result ? [] : [search(t('白馬岳で検索', 'Search for 白馬岳'), '白馬岳')]),
        ],
      },
      ...(result?.status === 'candidates' ? [candidates(lang, result)] : []),
    ],
  };
}

function readings(lang: Locale, result: NearbySnowResult, place: SnowPlace): Section {
  const { t, labels, stationCell, metric, timestamp } = dataFormat(lang);
  const { url, rows, hours, radiusKm, limit, suggestedRadiusKm } = result;
  const point = place.point === 'upper' || place.point === 'base' ? place.point : undefined;
  const heading = t('近い順の観測所', 'Stations by distance');
  const settings = {
    heading,
    nearbySnowForm: { placeId: place.id, point, hours, radiusKm, limit },
    // Markdown offers links for the choices presented by the HTML form.
    controls: [
      ...(point
        ? [
            link(t('上部', 'Upper slope'), change(url, 'point', 'upper')),
            link(t('山麓', 'Base'), change(url, 'point', 'base')),
          ]
        : []),
      ...snowfallHours.map((h) => link(h + t('時間降雪量', '-hour snowfall'), change(url, 'period_hours', h))),
    ],
  };
  if (!rows.length) {
    return {
      ...settings,
      heading: t('該当する観測所はありません', 'No stations in range'),
      paragraphs: [
        t(
          `半径${radiusKm} km以内に積雪を観測する気象庁の観測所はありません。`,
          `No JMA station measures snow depth within ${radiusKm} km.`,
        ),
        ...(suggestedRadiusKm === null
          ? [t('検索半径は上限に達しています。', 'The search radius is already at its maximum.')]
          : []),
      ],
      links:
        suggestedRadiusKm === null
          ? []
          : [
              link(
                t(`半径${suggestedRadiusKm} kmに広げて再検索`, `Expand search to ${suggestedRadiusKm} km`),
                change(url, 'radius_km', suggestedRadiusKm),
              ),
            ],
    };
  }
  return {
    ...settings,
    table: {
      headers: [
        labels.station,
        t('直線距離', 'Distance'),
        t(hours + '時間降雪量', hours + '-hour snowfall'),
        labels.snowDepth,
        labels.elevation,
        labels.prefecture,
        labels.published,
      ],
      rows: rows.map(({ station, distanceKm, observation, snowfall }) => [
        stationCell(station),
        distanceKm + ' km',
        metric(snowfall, 'snowfall'),
        metric(observation.snowDepth, 'snowDepth'),
        station.elevation + ' m',
        station.prefecture,
        timestamp(observation.publishedAt),
      ]),
    },
  };
}

export async function nearbySnowPage({
  data,
  url,
  lang,
  forecastEnabled,
  avalancheAvailable,
}: PageContext): Promise<Page> {
  const q = url.searchParams;
  if (!q.size) return searchPage(lang);
  if (q.getAll('q').length > 1 || q.getAll('place_id').length > 1) {
    throw new RangeError('Enter a single destination.');
  }
  const point = q.get('point') ?? undefined;
  if (point !== undefined && point !== 'upper' && point !== 'base') throw new RangeError('point');
  const kindParam = q.get('kind');
  const kind = placeKinds.find((value) => value === kindParam);
  if (q.getAll('kind').length > 1 || (kindParam !== null && !kind)) throw new RangeError('kind');
  const result = await data.nearbySnow({
    query: q.get('q') ?? undefined,
    kind,
    placeId: q.get('place_id') ?? undefined,
    point,
    hours: snowfallPeriodParam(q),
    radiusKm: numericParam(q, 'radius_km'),
    limit: numericParam(q, 'limit'),
    offset: numericParam(q, 'offset'),
  });
  const { place, observedAt, hours, rows, total, radiusKm } = result;
  if (!place) return searchPage(lang, result, kind);
  const { t, labels, href, name, timestamp } = dataFormat(lang);
  const origin = originLabel(place, lang);
  const location = place.location + ' · ' + origin + ' · ' + labels.elevation + ' ' + elevation(place);
  const navigation: Link[] = [];
  const cameras =
    place.kind === 'ski_resort' ? (await import('./live-cameras')).liveCameraSection(lang, place.id) : null;
  if (cameras?.table) {
    const target = '#' + cameras.id;
    navigation.push({ ...link(cameras.heading, target), markdownHref: result.url + target });
  }
  if (forecastEnabled) navigation.push(...forecastPointLinks(url.origin, lang, place));
  if (avalancheAvailable?.(place))
    navigation.push({
      label: t('雪崩情報を調べる', 'Check regional avalanche information'),
      href: destinationUrl(url.origin + href(avalanchePath), place),
      nofollow: true,
    });
  return {
    title: t(place.name + '周辺の降雪量と積雪深', 'Snowfall and snow depth near ' + place.name),
    description: t(
      '数値は各観測所での観測値です。山頂やゲレンデとは標高や雪の状況が異なります。',
      'Readings are from nearby JMA stations. Elevation and snow conditions may differ at the summit or on the slopes.',
    ),
    dataset: rows.length
      ? schema(['Snow depth', hours + '-hour snowfall'], rows.map((row) => name(row.station)).join(', '), observedAt)
      : undefined,
    dataView: {
      facts: [
        { label: t('起点', 'Origin'), value: location },
        { label: t('緯度・経度', 'Latitude, longitude'), value: place.latitude + ', ' + place.longitude },
        { label: t('地点ID', 'Place ID'), value: link(place.id, place.url) },
        { label: t('検索半径', 'Radius'), value: radiusKm + ' km' },
        { label: t('表示件数 / 該当件数', 'Shown / matched'), value: rows.length + ' / ' + total },
        ...(rows.length ? [{ label: labels.observed, value: timestamp(observedAt) }] : []),
        { label: labels.source, value: link(t('気象庁', 'JMA'), result.source) },
        { label: t('地点情報', 'Place data'), value: placeSource(lang, place) },
      ],
      navigation: navigation.length ? navigation : undefined,
    },
    sections: [
      readings(lang, result, place),
      ...(cameras ? [cameras] : []),
      {
        heading: t('ほかの目的地を探す', 'Find another destination'),
        search: { target: 'place', query: '' },
        controls: [link(t('山・スキー場を検索', 'Search mountains and ski resorts'), href(nearbySnowPath))],
      },
    ],
  };
}
