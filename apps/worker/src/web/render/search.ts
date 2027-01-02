import { nearbySnowPath } from '@powdercrawl/snow-data/query';
import { maxStationQueryLength } from '@powdercrawl/snow-data/query/filters';
import { forecastPath, type Locale, localPath, type SearchTarget, type Section, translator } from '../model';
import { escapeHtml } from './html';
import { icon } from './icons';

function searchText(target: SearchTarget, lang: Locale) {
  const t = translator(lang);
  switch (target) {
    case 'station':
      return {
        label: t('観測所名・番号・所在地・地域', 'Station name, number, address or region'),
        placeholder: t('観測所名・地名で検索', 'Search by station name or place'),
      };
    case 'ski_resort':
      return {
        label: t('スキー場名', 'Ski resort name in Japanese'),
        placeholder: t('スキー場名で検索', 'Ski resort name in Japanese'),
      };
    case 'mountain':
      return { label: t('山名', 'Mountain name'), placeholder: t('山名で検索', 'Search by mountain name') };
    case 'forecast':
    case 'place':
      return {
        label: t('山名・スキー場名', 'Mountain or ski resort name'),
        placeholder: t('山名・スキー場名で検索', 'Search by mountain or ski resort name'),
      };
  }
}

export const searchId = (target: SearchTarget) => target.replace('_', '-');

export const searchAction = (target: SearchTarget, lang: Locale) =>
  localPath(target === 'station' ? '/stations' : target === 'forecast' ? forecastPath : nearbySnowPath, lang);

/** The contents of a search form. The home page adds examples, which it types out in the empty field. */
export function renderSearchFields(
  { target, query, filters = [] }: NonNullable<Section['search']>,
  lang: Locale,
  examples?: string[],
) {
  const t = translator(lang);
  const id = searchId(target);
  const { label, placeholder } = searchText(target, lang);
  const station = target === 'station';
  const kind = station || target === 'place' || target === 'forecast' ? [] : [['kind', target]];
  // Clearing an active station search lists every station again. The other searches need a name.
  const required = station && query ? '' : ' required pattern=".*\\S.*"';
  return `${icon('search')}
    <label class="visually-hidden" for="${id}-query">${label}</label>
    <span class="query-field">
      <input type="search" id="${id}-query" name="q" autocomplete="off"${required} placeholder="${placeholder}" value="${escapeHtml(query)}"${station ? ` data-query-limit="${maxStationQueryLength}"` : ''}>
      ${examples ? `<span class="query-typing" data-examples="${escapeHtml(JSON.stringify(examples))}" aria-hidden="true" hidden></span>` : ''}
    </span>
    ${[...kind, ...filters].map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`).join('')}
    ${
      station
        ? `<div id="station-suggestions" class="station-dropdown" role="listbox" aria-label="${t('観測所の候補', 'Station suggestions')}" hidden></div>
    <div id="station-search-status" class="visually-hidden" role="status"></div>`
        : ''
    }`;
}

export function renderSearchButton(lang: Locale, attributes = '') {
  const label = translator(lang)('検索', 'Search');
  return `<button class="send-query" type="submit"${attributes} aria-label="${label}">${icon('forward')}</button>`;
}

export function renderSearchBox(search: NonNullable<Section['search']>, lang: Locale) {
  const { label } = searchText(search.target, lang);
  return `<div class="search-box">
    <form class="search-form" role="search" aria-label="${label}" method="get" action="${searchAction(search.target, lang)}">
      ${renderSearchFields(search, lang)}
      ${renderSearchButton(lang)}
    </form>
  </div>`;
}
