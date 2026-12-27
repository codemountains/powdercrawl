import type { Env } from '../../env';
import { snowCoverMap } from '../../viirs/map';
import { type SnowCover, SnowCoverError, snowCover, snowCoverQuery } from '../../viirs/service';
import { type Locale, link, localPath, type Page, snowCoverApi, snowCoverPath, translator } from '../model';
import { escapeHtml } from '../render/html';
import { type Format, pageResponse } from '../respond';

function summary(result: SnowCover) {
  const { lang, date, retrievedAt, point } = result;
  const t = translator(lang);
  const lines = [
    t(`対象日 ${date}（UTC）・取得日時 ${retrievedAt}`, `Product date ${date} (UTC) · Retrieved ${retrievedAt}`),
  ];
  if (point) {
    const { latitude, longitude, snow, code, ndsi, observedDate, cloudPersistenceDays } = point;
    const classification =
      snow === null
        ? code === 239 || code === 237
          ? t('水域', 'Water')
          : t('判定不能', 'Unknown')
        : snow
          ? t('積雪あり', 'Snow detected')
          : t('積雪なし', 'No snow detected');
    lines.push(
      `${latitude}, ${longitude} · ${classification} · NDSI ${ndsi ?? '—'} · ${t('コード', 'Code')} ${code ?? '—'}`,
    );
    lines.push(
      observedDate
        ? t(
            `観測日 ${observedDate}（UTC）・対象日の${cloudPersistenceDays}日前`,
            `Observed ${observedDate} (UTC) · ${cloudPersistenceDays} day(s) before the product date`,
          )
        : t('観測日不明', 'Observation date unknown'),
    );
  }
  return lines;
}

function mapView(origin: string, result: SnowCover) {
  const { lang, dates, date, point } = result;
  const t = translator(lang);
  const options = dates.map((day) => `<option${day === date ? ' selected' : ''}>${day}</option>`).join('');
  return `<script type="application/json" id="viirs-initial">${JSON.stringify(result).replace(/</g, '\\u003c')}</script>
    ${snowCoverMap(origin, lang, false)}
    <div class="viirs-fallback">
      ${summary(result)
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join('')}
      <form class="nearby-form" action="${localPath(snowCoverPath, lang)}">
        <label>${t('対象日', 'Product date')}<select name="date">${options}</select></label>
        <label>${t('緯度', 'Latitude')}<input type="number" name="latitude" value="${point?.latitude ?? ''}" min="20" max="46" step="any" required></label>
        <label>${t('経度', 'Longitude')}<input type="number" name="longitude" value="${point?.longitude ?? ''}" min="122" max="154" step="any" required></label>
        <button>${t('積雪を調べる', 'Check snow cover')}</button>
      </form>
    </div>`;
}

export async function snowCoverPage(env: Env, request: Request, lang: Locale, format: Format) {
  const t = translator(lang);
  const url = new URL(request.url);
  const path = snowCoverPath;
  const page: Page = {
    title: t('日本の衛星積雪域マップ', 'Satellite snow cover in Japan'),
    description: t(
      '地図上の地点を選ぶと、積雪の有無と観測日を確認できます。雲などの影響で、対象日より前の観測が使われることがあります。',
      'Select a point to see whether snow was detected and when. Clouds and gaps can cause earlier observations to appear on the selected day.',
    ),
    sections: [],
  };
  try {
    const result = await snowCover(env, url.origin, lang, snowCoverQuery(url.searchParams, lang));
    if (format === 'html') page.snowCoverMap = mapView(url.origin, result);
    else {
      page.sections.push({
        paragraphs: [...summary(result), t('選べる対象日', 'Available dates') + ' · ' + result.dates.join(', ')],
        links: [
          link(t('この対象日の地図', 'Map for this date'), result.url),
          link('JSON', snowCoverApi + new URL(result.url).search + '&lang=' + lang),
        ],
      });
    }
    page.dataset = { isBasedOn: result.doi, spatialCoverage: 'Japan' };
    page.datasetSource = 'NASA NSIDC DAAC';
    page.sections.push({
      links: [
        link(
          t('積雪判定と観測日の見方', 'How to read snow cover and observation dates'),
          localPath('/methodology', lang) + '#snow-cover',
        ),
        link(result.source, result.doi),
      ],
    });
  } catch (error) {
    if (!(error instanceof SnowCoverError)) throw error;
    page.status = error.status;
    page.description = error.message;
    page.sections.push({
      links: [link(t('最新の積雪域を確認', 'Check the latest snow cover'), localPath(path, lang))],
    });
  }
  const response = await pageResponse(page, { env, path, url, lang, format, request, status: page.status });
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}
