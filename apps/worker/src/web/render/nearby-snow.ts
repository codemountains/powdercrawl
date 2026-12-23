import { maxNearbyRadiusKm, maxResultLimit, nearbySnowPath, snowfallHours } from '@powdercrawl/snow-data/query';
import { type Locale, localPath, type Section, translator } from '../model';
import { escapeHtml } from './html';

export function renderNearbySnowForm(form: NonNullable<Section['nearbySnowForm']>, lang: Locale) {
  const t = translator(lang);
  const action = localPath(nearbySnowPath, lang);
  if ('query' in form) {
    const label =
      form.kind === 'mountain'
        ? t('山名', 'Mountain name')
        : form.kind === 'ski_resort'
          ? t('スキー場名', 'Ski resort name')
          : t('山名・スキー場名', 'Mountain or ski resort name');
    const kind = form.kind ? `<input type="hidden" name="kind" value="${form.kind}">` : '';
    return `<form class="nearby-form" role="search" aria-label="${label}" method="get" action="${action}">
      <label>${label}<input type="search" required pattern=".*\\S.*" name="q" value="${escapeHtml(form.query)}"></label>
      ${kind}
      <button type="submit">${t('検索', 'Search')}</button>
    </form>`;
  }
  const option = (value: string | number, label: string, selected: boolean) =>
    `<option value="${value}"${selected ? ' selected' : ''}>${label}</option>`;
  const point = form.point
    ? `<label>${t('起点', 'Origin')}<select name="point">
        ${option('upper', t('上部', 'Upper slope'), form.point === 'upper')}
        ${option('base', t('山麓', 'Base'), form.point === 'base')}
      </select></label>`
    : '';
  const periods = snowfallHours
    .map((hours) => option(hours, hours + t('時間', ' hours'), hours === form.hours))
    .join('');
  return `<form class="nearby-form" method="get" action="${action}" aria-label="${t('観測所の検索条件', 'Station search settings')}">
    <input type="hidden" name="place_id" value="${escapeHtml(form.placeId)}">
    ${point}
    <label>${t('降雪量の集計期間', 'Snowfall period')}<select name="period_hours">${periods}</select></label>
    <label>${t('検索半径', 'Radius')} (km)<input type="number" name="radius_km" required min="${Number.MIN_VALUE}" step="any" max="${maxNearbyRadiusKm}" value="${form.radiusKm}"></label>
    <label>${t('表示件数', 'Station limit')}<input type="number" name="limit" required min="1" max="${maxResultLimit}" value="${form.limit}"></label>
    <button type="submit">${t('適用', 'Apply')}</button>
  </form>`;
}
