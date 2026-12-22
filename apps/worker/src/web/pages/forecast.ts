import type { Env } from '../../env';
import {
  dailyVariable,
  type Forecast,
  type ForecastInput,
  type Model,
  parseInput,
  seriesKey,
  type Variable,
} from '../../forecast/provider';
import { ForecastError, getForecast } from '../../forecast/service';
import { jstTime } from '../data-format';
import { type Locale, link, type Page, type Section, translator } from '../model';
import { numericParam } from './params';

const modelNames: Record<Model, string> = {
  jma_seamless: 'JMA Seamless',
  ecmwf_ifs: 'ECMWF IFS',
  gfs_seamless: 'GFS Seamless',
  icon_seamless: 'ICON Seamless',
};

const labels: Record<Variable, [string, string]> = {
  snowfall: ['1時間降雪量', '1-hour snowfall'],
  snow_depth: ['積雪深', 'Snow depth'],
  precipitation: ['1時間降水量', '1-hour precipitation'],
  rain: ['1時間雨量', '1-hour rain'],
  temperature_2m: ['気温（地上2 m）', 'Air temperature at 2 m'],
  wet_bulb_temperature_2m: ['湿球温度（地上2 m）', 'Wet-bulb temperature at 2 m'],
  wind_speed_10m: ['風速（地上10 m）', 'Wind speed at 10 m'],
  wind_direction_10m: ['風向（地上10 m）', 'Wind direction at 10 m'],
  wind_gusts_10m: ['突風（地上10 m）', 'Wind gusts at 10 m'],
  freezing_level_height: ['0℃高度', 'Freezing level'],
};

export function forecastQuery(query: URLSearchParams) {
  const parameters = ['latitude', 'longitude', 'elevation', 'forecast_days', 'models', 'hourly'];
  for (const key of query.keys()) {
    if (!parameters.includes(key) || query.getAll(key).length > 1) throw new RangeError('Invalid forecast query');
  }
  return parseInput({
    latitude: numericParam(query, 'latitude'),
    longitude: numericParam(query, 'longitude'),
    elevation: numericParam(query, 'elevation'),
    forecast_days: numericParam(query, 'forecast_days'),
    models: query.get('models')?.split(','),
    hourly: query.get('hourly')?.split(','),
  });
}

export function forecastView({ data, request, fetchedAt, source }: Forecast, lang: Locale): Page {
  const t = translator(lang);
  const multiple = request.models.length > 1;
  const grid = t('応答の格子中心（緯度・経度）', 'Returned grid center (latitude, longitude)');
  const elevation = t('応答の標高', 'Returned elevation');
  const retrieved = t('取得時刻', 'Retrieved');
  const dailyTitle = t('日別降雪量', 'Daily snowfall totals');
  const dailyKeys = request.models.map((model) => seriesKey(request, model, dailyVariable));
  const daily: Section = {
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
  return {
    title: t('モデル別の気象予報', 'Weather forecasts by model'),
    description: t(
      'Open-Meteo の予報値をモデル別に掲載しています。予報格子の中心は指定地点から離れている場合があり、山頂や斜面の実際の状況とは大きく異なることがあります。表の「—」は値がないことを示します。',
      'Open-Meteo forecasts by model. Grid centers can lie away from the requested point. Conditions on a summit or slope can differ considerably. A dash (—) marks an unavailable value.',
    ),
    dataView: {
      facts: [
        {
          label: t('指定した緯度・経度', 'Requested latitude, longitude'),
          value: request.latitude + ', ' + request.longitude,
        },
        {
          label: t('指定標高', 'Requested elevation'),
          value: request.elevation === undefined ? t('指定なし', 'Unspecified') : request.elevation + ' m',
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
        { label: t('ライセンス', 'License'), value: link('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/') },
      ],
      navigation: [link(dailyTitle, '#daily'), ...request.models.map((model) => link(modelNames[model], '#' + model))],
    },
    sections: [
      daily,
      ...request.models.map((model): Section => {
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
            headers: [
              t('予報対象日時（JST）', 'Forecast time (JST)'),
              ...keys.map((key, i) => {
                const unit = data.hourly_units[key];
                return t(...labels[request.hourly[i]]) + (unit === 'undefined' ? '' : ' (' + unit + ')');
              }),
            ],
            rows: data.hourly.time.map((time, i) => [
              { kind: 'time', iso: time + '+09:00', label: time.replace('T', ' ') },
              ...keys.map((key) => String(data.hourly[key][i] ?? '—')),
            ]),
          },
        };
      }),
    ],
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
  let input: ForecastInput;
  try {
    input = forecastQuery(url.searchParams);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    url.search = '';
    return {
      status: 400,
      title: t('予報の検索条件を確認してください', 'Invalid forecast query'),
      description: t(
        '日本周辺の緯度と経度が必要です。標高、予報日数、モデル名、予報項目もご確認ください。',
        'Enter a latitude and longitude in or around Japan. Check the elevation, forecast days, model names and hourly variables.',
      ),
      sections: [],
    };
  }

  try {
    return forecastView(await getForecast(env, input, request, ctx), lang);
  } catch (error) {
    if (!(error instanceof ForecastError)) throw error;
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
