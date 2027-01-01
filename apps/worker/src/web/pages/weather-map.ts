import type { Env } from '../../env';
import { weatherMap } from '../../weather-map/map';
import {
  reliefOrigin,
  selectWeatherMap,
  type WeatherMap,
  WeatherMapError,
  weatherMapQuery,
} from '../../weather-map/service';
import { jstTime } from '../data-format';
import { type Locale, link, localPath, type Page, statusPageUrl, translator, weatherMapPath } from '../model';
import { escapeHtml } from '../render/html';
import { type Format, pageResponse } from '../respond';
import { isForecastCrawler } from './forecast';

function summary(result: WeatherMap) {
  const { lang, analysisTimes, forecastTimes, run, model, time, retrievedAt, layer, wind, temperature, warnings } =
    result;
  const t = translator(lang);
  const retrieval = {
    analysis_index: t('気象庁の解析時刻一覧を確認 ', 'JMA analysis index checked '),
    forecast_grid: t('予報格子を取得 ', 'Forecast grid retrieved '),
    grid_index: t('予報格子の一覧を確認 ', 'Forecast inventory checked '),
  };
  const forecast = layer === 'snow' ? t('降雪水量', 'Snowfall water equivalent') : t('降水量', 'Total precipitation');
  const range = (times: string[]) =>
    times.length ? jstTime(times[0]) + ' – ' + jstTime(times[times.length - 1]) + ' JST' : '—';
  return [
    t('表示時刻 ', 'Selected hour ') + jstTime(time) + ' JST',
    t('気象庁の解析降雪量（3時間、cm） ', 'JMA analyzed snowfall (3 hours, cm) ') + range(analysisTimes),
    model.toUpperCase() + ' · ' + forecast + ' (mm) · ' + range(forecastTimes),
    ...(run ? [t('モデル初期時刻 ', 'Model initialization ') + jstTime(run) + ' JST'] : []),
    ...(wind ? [t('地上10 mの風（m/s）', 'Wind at 10 m (m/s)')] : []),
    ...(temperature ? [t('上空の気温（°C）', 'Temperature aloft (°C)') + ' · ' + temperature + ' hPa'] : []),
    retrieval[result.retrieval] + jstTime(retrievedAt) + ' JST',
    ...warnings,
  ];
}

export async function weatherMapPage(
  env: Env,
  request: Request,
  lang: Locale,
  format: Format,
  waitUntil: ExecutionContext['waitUntil'],
) {
  const t = translator(lang);
  const url = new URL(request.url);
  const page: Page = {
    title: t('降雪・風の地図', 'Snowfall and wind map'),
    description: t(
      '気象庁の3時間解析降雪量（cm）から、モデル別の降雪水量・降水量の予報（mm）までをたどれます。風と上空の気温を重ねて比較できます。',
      'Follow three-hour snowfall analyses (cm) and model forecasts of snowfall water equivalent or precipitation (mm). Compare wind and temperatures aloft over time.',
    ),
    sections: [],
  };
  try {
    const selection = weatherMapQuery(url.searchParams, lang);
    const result = await selectWeatherMap(
      env,
      url.origin,
      lang,
      selection,
      waitUntil,
      isForecastCrawler(request.headers.get('User-Agent')),
    );
    if (format === 'html') {
      const json = JSON.stringify(result).replace(/</g, '\\u003c');
      const fallback = summary(result)
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join('');
      page.weatherMap = `<script type="application/json" id="weather-map-initial">${json}</script>${weatherMap(url.origin, lang, false)}<noscript>${fallback}</noscript>`;
    }
    page.sections.push({
      ...(format === 'markdown' ? { paragraphs: summary(result) } : {}),
      links: [
        ...(format === 'markdown' ? [link(t('地図を開く', 'Open map'), result.url)] : []),
        link(
          t('地図の見方・データの出典', 'How to read this map and its sources'),
          localPath('/methodology', lang) + '#weather-map',
        ),
        link(t('気象庁「今後の雪」', 'JMA snowfall analysis'), result.source.analysis),
        link('Open-Meteo', result.source.forecast),
        link('CC BY 4.0', result.source.license),
      ],
    });
  } catch (error) {
    if (!(error instanceof WeatherMapError)) throw error;
    page.status = error.status;
    page.description = error.message;
    page.sections.push({
      links: [link(t('最新の地図を開く', 'Open the latest map'), localPath(weatherMapPath, lang))],
    });
  }
  const response = await pageResponse(page, {
    env,
    path: weatherMapPath,
    url,
    lang,
    format,
    request,
    status: page.status,
  });
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set(
    'Content-Security-Policy',
    `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' ${reliefOrigin} ${statusPageUrl}; img-src 'self' blob: data: ${reliefOrigin}; worker-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'`,
  );
  return response;
}
