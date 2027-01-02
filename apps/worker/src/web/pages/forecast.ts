import { type Place, placePageSize, searchPlaces } from '@powdercrawl/snow-data/query';
import type { Env } from '../../env';
import { resolveForecast } from '../../forecast/location';
import { dailyVariable, type Forecast, type Model, seriesKey, type Variable } from '../../forecast/provider';
import { ForecastError, getForecast } from '../../forecast/service';
import { clientFamily } from '../../observability';
import { jstTime } from '../data-format';
import { forecastLicenseUrl, forecastPointUrl, type Locale, link, type Page, type Section, translator } from '../model';
import { originLabel, placeSource } from '../place-format';
import { numericParam } from './params';

const modelNames: Record<Model, string> = {
  jma_seamless: 'JMA Seamless',
  ecmwf_ifs: 'ECMWF IFS',
  gfs_seamless: 'GFS Seamless',
  icon_seamless: 'ICON Seamless',
};

type ForecastSection = Section & { id: string; heading: string };

const labels: Record<Variable, [string, string] | { pressure: string }> = {
  snowfall: ['1時間降雪量', '1-hour snowfall'],
  snow_depth: ['積雪深', 'Snow depth'],
  precipitation: ['1時間降水量', '1-hour precipitation'],
  rain: ['1時間雨量', '1-hour rain'],
  temperature_2m: ['気温（地上2 m）', 'Air temperature at 2 m'],
  temperature_850hPa: { pressure: '850 hPa' },
  temperature_700hPa: { pressure: '700 hPa' },
  temperature_500hPa: { pressure: '500 hPa' },
  wet_bulb_temperature_2m: ['湿球温度（地上2 m）', 'Wet-bulb temperature at 2 m'],
  wind_speed_10m: ['風速（地上10 m）', 'Wind speed at 10 m'],
  wind_direction_10m: ['風向（地上10 m）', 'Wind direction at 10 m'],
  wind_gusts_10m: ['突風（地上10 m）', 'Wind gusts at 10 m'],
  freezing_level_height: ['0℃高度', 'Freezing level'],
  cloud_cover: ['総雲量', 'Total cloud cover'],
  cloud_cover_low: ['下層雲量', 'Low cloud cover'],
  cloud_cover_mid: ['中層雲量', 'Mid-level cloud cover'],
  cloud_cover_high: ['上層雲量', 'High cloud cover'],
};

export function forecastQuery(query: URLSearchParams, lang: Locale) {
  const parameters = ['latitude', 'longitude', 'elevation', 'place_id', 'point', 'forecast_days', 'models', 'hourly'];
  for (const key of query.keys()) {
    if (!parameters.includes(key) || query.getAll(key).length > 1) throw new RangeError('Invalid forecast query');
  }
  return resolveForecast(
    {
      place_id: query.get('place_id') ?? undefined,
      point: query.get('point') ?? undefined,
      latitude: numericParam(query, 'latitude'),
      longitude: numericParam(query, 'longitude'),
      elevation: numericParam(query, 'elevation'),
      forecast_days: numericParam(query, 'forecast_days'),
      models: query.get('models')?.split(','),
      hourly: query.get('hourly')?.split(','),
    },
    lang,
  );
}

export function forecastView({ data, request, fetchedAt, source }: Forecast, lang: Locale, place?: Place): Page {
  const t = translator(lang);
  const multiple = request.models.length > 1;
  const columns = request.hourly.map((variable) => labels[variable]);
  const aloftOnly = columns.every((label) => 'pressure' in label);
  const names = columns.map((label) => {
    if (!('pressure' in label)) return t(...label);
    if (aloftOnly) return label.pressure;
    return t('気温（' + label.pressure + '）', 'Air temperature at ' + label.pressure);
  });
  const pressureNote = columns.some((label) => 'pressure' in label)
    ? t(
        '寒気の流入を調べるには、モデルごとに同じ気圧面の気温を時系列で比較してください。気圧面の高度は場所や時刻によって変わります。',
        ' To check for incoming cold air, track temperatures over time at the same pressure level in each model. The height of each level varies by location and time.',
      )
    : '';
  const grid = t('応答の格子中心（緯度・経度）', 'Returned grid center (latitude, longitude)');
  const elevation = t('応答の標高', 'Returned elevation');
  const retrieved = t('取得時刻', 'Retrieved');
  const dailyTitle = t('日別降雪量', 'Daily snowfall totals');
  const dailyKeys = request.models.map((model) => seriesKey(request, model, dailyVariable));
  const daily: ForecastSection = {
    id: 'daily',
    heading: dailyTitle,
    paragraphs: [
      t(
        '日本時間の1日ごとに、Open-Meteo が提供する合計降雪量を負の値も含めてそのまま表示します。',
        'Each total covers one calendar day in JST. Values appear as supplied by Open-Meteo, including negative values.',
      ),
    ],
    table: {
      headers: [
        t('予報対象日（JST）', 'Forecast date (JST)'),
        ...request.models.map((model, i) => modelNames[model] + ' (' + data.daily_units[dailyKeys[i]] + ')'),
      ],
      rows: data.daily.time.map((date, i) => [
        { kind: 'time', iso: date, label: date },
        ...dailyKeys.map((key) => String(data.daily[key][i] ?? '—')),
      ]),
    },
  };
  const hourly = request.models.map((model): ForecastSection => {
    const keys = request.hourly.map((variable) => seriesKey(request, model, variable));
    const metadata = multiple ? data.modelMetadata[model] : undefined;
    return {
      id: model,
      heading: modelNames[model],
      paragraphs: metadata
        ? [
            `${grid} ${metadata.latitude}, ${metadata.longitude} · ${elevation} ${metadata.elevation} m · ${retrieved} ${jstTime(metadata.fetchedAt)} JST`,
          ]
        : undefined,
      table: {
        presentation: aloftOnly ? 'pressure' : undefined,
        headers: [
          aloftOnly ? t('日時（JST）', 'Time (JST)') : t('予報対象日時（JST）', 'Forecast time (JST)'),
          ...keys.map((key, i) => {
            const unit = data.hourly_units[key];
            return names[i] + (unit === 'undefined' ? '' : ' (' + unit + ')');
          }),
        ],
        rows: data.hourly.time.map((time, i) => [
          { kind: 'time', iso: time + '+09:00', label: time.replace('T', ' ') },
          ...keys.map((key) => String(data.hourly[key][i] ?? '—')),
        ]),
      },
    };
  });
  const tables = aloftOnly ? [...hourly, daily] : [daily, ...hourly];
  return {
    title: aloftOnly
      ? t(
          '上空の気温予報（' + (place?.name ?? '指定座標') + '周辺）',
          'Upper-air temperature forecasts near ' + (place?.name ?? 'the requested coordinates'),
        )
      : place
        ? t(place.name + '周辺のモデル別予報', 'Model forecasts near ' + place.name)
        : t('指定座標周辺のモデル別予報', 'Model forecasts near the requested coordinates'),
    description:
      t(
        'Open-Meteo が提供する数値予報モデル別の値をそのまま掲載しています。表の「—」は値がないことを示します。',
        'Powdercrawl displays each model’s forecast as supplied by Open-Meteo. A dash (—) marks an unavailable value.',
      ) + pressureNote,
    dataView: {
      facts: [
        ...(place
          ? [
              { label: t('検索に使った地点', 'Search point'), value: originLabel(place, lang) },
              { label: t('所在地', 'Location'), value: place.location },
              { label: t('地点ID', 'Place ID'), value: place.id },
              { label: t('地点情報', 'Place data'), value: placeSource(lang, place) },
            ]
          : []),
        {
          label: t('指定した緯度・経度', 'Requested latitude, longitude'),
          value: request.latitude + ', ' + request.longitude,
        },
        {
          label: t('指定標高', 'Requested elevation'),
          value:
            request.elevation !== undefined
              ? request.elevation + ' m'
              : place
                ? t('Open-Meteo の地形標高を使用', 'Using Open-Meteo terrain elevation')
                : t('指定なし', 'Unspecified'),
        },
        ...(multiple
          ? []
          : [
              { label: grid, value: data.latitude + ', ' + data.longitude },
              { label: elevation, value: data.elevation + ' m' },
              {
                label: retrieved,
                value: { kind: 'time' as const, iso: fetchedAt, label: jstTime(fetchedAt) + ' JST' },
              },
            ]),
        { label: t('出典', 'Source'), value: link('Open-Meteo', source) },
        { label: t('ライセンス', 'License'), value: link('CC BY 4.0', forecastLicenseUrl) },
      ],
      navigation: tables.map(({ heading, id }) => link(heading, '#' + id)),
    },
    sections: [
      ...tables,
      {
        heading: t('予報値について', 'About these forecasts'),
        paragraphs: [
          t(
            'Powdercrawl は独自の予報や補正を行いません。予報格子の中心は指定地点とずれることがあり、山頂やゲレンデでは大きな誤差が生じる場合があります。',
            'Powdercrawl does not produce or adjust forecasts. Grid centers can differ from the requested point, and forecast errors can be large on summits and ski slopes.',
          ),
        ],
      },
    ],
  };
}

export function isForecastCrawler(agent: string | null) {
  if (!agent) return false;
  // Some user-directed fetchers share a logging family with a crawler or link to a crawler help page.
  if (/\b(?:Perplexity-User|ExaUser|meta-externalfetcher)\b/i.test(agent)) return false;
  if (/\bmeta-(?:webindexer|externalads)\b/i.test(agent)) return true;
  switch (clientFamily(agent)) {
    case 'browser':
    case 'other':
    case 'chatgpt-user':
    case 'claude-user':
    case 'openai-mcp':
    case 'release-check':
      return false;
    default:
      return true;
  }
}

function forecastSearch(url: URL, lang: Locale): Page {
  const t = translator(lang);
  const params = url.searchParams;
  const query = params.get('q') ?? '';
  const offset = numericParam(params, 'offset') ?? 0;
  if (params.size && (params.getAll('q').length !== 1 || params.size !== (params.has('offset') ? 2 : 1)))
    throw new RangeError('Invalid forecast search');
  const results = params.size ? searchPlaces(lang, { query, offset }) : undefined;
  const places = results?.place ? [results.place] : (results?.candidates ?? []);
  const pageLink = (label: string, start: number) => {
    const target = new URL(url);
    target.searchParams.set('offset', String(start));
    return link(label, target.href);
  };
  const sections: Section[] = [{ search: { target: 'forecast', query } }];
  if (results)
    sections.push({
      heading: places.length
        ? t('地点を選ぶ', 'Choose a location')
        : t('該当する地点がありません', 'No matching locations'),
      links: [
        ...(offset > 0 ? [pageLink(t('前の候補', 'Previous matches'), Math.max(0, offset - placePageSize))] : []),
        ...(offset + placePageSize < results.total
          ? [pageLink(t('次の候補', 'Next matches'), offset + placePageSize)]
          : []),
      ],
      ...(places.length
        ? {
            table: {
              headers: [t('地点', 'Location'), t('所在地・山域', 'Area'), t('起点', 'Reference point')],
              rows: places.map((place) => [
                { ...link(place.name, forecastPointUrl(url.origin, lang, place).href), nofollow: true },
                place.location,
                originLabel(place, lang),
              ]),
            },
          }
        : {}),
    });
  return {
    title: t('地点予報', 'Point forecasts'),
    description: t(
      '山名やスキー場名で検索し、地点を選ぶと周辺のモデル別予報を確認できます。',
      'Search for a mountain or ski resort and select a location to compare nearby forecasts by model.',
    ),
    dataView: { schemaType: 'CollectionPage' },
    sections,
  };
}

export async function forecastPage(
  env: Env,
  request: Request,
  url: URL,
  lang: Locale,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Page> {
  const t = translator(lang);
  let selection: ReturnType<typeof forecastQuery>;
  try {
    if (!url.searchParams.size || url.searchParams.has('q')) return forecastSearch(url, lang);
    selection = forecastQuery(url.searchParams, lang);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    url.search = '';
    return {
      status: 400,
      title: t('予報の検索条件を確認してください', 'Invalid forecast query'),
      description: t(
        '地点IDまたは日本周辺の緯度・経度を指定してください。地点IDが不明な場合は名前から再検索してください。標高、予報日数、モデル名、予報項目もご確認ください。',
        'Enter a place ID or coordinates in or around Japan. Search by name for a current place ID. Check the elevation, forecast days, model names and hourly variables.',
      ),
      sections: [],
    };
  }

  try {
    const mode = isForecastCrawler(request.headers.get('User-Agent')) ? 'cache-only' : 'on-demand';
    return forecastView(await getForecast(env, selection.input, request, ctx, 'web', mode), lang, selection.place);
  } catch (error) {
    if (!(error instanceof ForecastError)) throw error;
    if (error.status === 403) {
      return {
        status: 403,
        title: t('自動巡回による予報取得の制限', 'Forecast access for crawlers'),
        description: t(
          '自動クローラーはキャッシュにある予報のみ取得できます。',
          'Automated crawlers can only read cached forecasts.',
        ),
        sections: [],
      };
    }
    return {
      status: error.status,
      title: t('予報を取得できませんでした', 'Forecast unavailable'),
      description:
        error.status === 429
          ? t(
              '予報の取得上限に達しました。時間をおいてお試しください。',
              'The forecast request limit was reached. Try again later.',
            )
          : t('しばらくしてからもう一度お試しください。', 'Try again in a little while.'),
      sections: [],
    };
  }
}
