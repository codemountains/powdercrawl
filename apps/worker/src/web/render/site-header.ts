import {
  type Locale,
  localPath,
  matchSnowfallRanking,
  snowCoverPath,
  snowfallTotalsPath,
  translator,
  weatherMapPath,
} from '../model';
import { escapeHtml } from './html';
import { icon } from './icons';

interface NavigationItem {
  label: string;
  route: string;
  hint?: string;
}

export function renderSiteHeader(
  lang: Locale,
  path: string,
  alternate: string,
  avalancheRoute?: string,
  forecastEnabled = false,
) {
  const t = translator(lang);
  const nearby = t('周辺の降雪量と積雪深を見る', 'See snowfall and snow depth nearby');
  const placeGroups: NavigationItem[][] = [
    [
      { label: t('スキー場', 'Ski resorts'), route: '/ski-resorts', hint: nearby },
      { label: t('山', 'Mountains'), route: '/mountains', hint: nearby },
    ],
    [
      { label: t('観測所', 'Stations'), route: '/stations', hint: t('気象庁の観測所を探す', 'Find a JMA station') },
      {
        label: t('地域', 'Areas'),
        route: '/regions',
        hint: t('地方・都道府県から探す', 'Browse by region or prefecture'),
      },
    ],
  ];
  const others: NavigationItem[] = [
    { label: t('ランキング', 'Rankings'), route: '/rankings' },
    ...(forecastEnabled ? [{ label: t('気象マップ', 'Weather map'), route: weatherMapPath }] : []),
    { label: t('積雪域', 'Snow cover'), route: snowCoverPath },
    { label: t('高層観測', 'Upper air'), route: '/upper-air' },
    ...(avalancheRoute ? [{ label: t('雪崩情報', 'Avalanche info'), route: avalancheRoute }] : []),
    { label: t('使い方', 'Guide'), route: '/docs' },
  ];
  // Regional and time-window rankings belong with the rankings, whatever their URLs start with.
  const ranking = matchSnowfallRanking(path) || path === snowfallTotalsPath;
  const section = ranking ? '/rankings' : '/' + path.split('/')[1];
  const item = ({ label, route, hint }: NavigationItem) => {
    const current = route === path ? ' aria-current="page"' : route === section ? ' aria-current="true"' : '';
    const text = hint ? `<b>${label}</b> <span>${hint}</span>` : label;
    return `<a href="${localPath(route, lang)}"${current}>${text}</a>`;
  };
  const otherLinks = others.map(item).join('');
  const placesLabel = t('場所を探す', 'Places');
  const altLang = t('en', 'ja');
  const languageName = t('English', '日本語');
  const language = `<a class="site-language" lang="${altLang}" aria-label="${languageName}" hreflang="${altLang}" href="${escapeHtml(alternate)}">${icon('languages')}<span>${languageName}</span></a>`;
  const navLabel = t('メインナビゲーション', 'Main navigation');
  return `<header class="site-header">
    <div class="site-header-frame">
      <a class="site-wordmark" href="${localPath('/', lang)}">
        <picture><source media="(prefers-reduced-motion: no-preference)" srcset="/powdercrawl-icon.svg"><img src="/powdercrawl-icon.png" width="28" height="28" alt=""></picture>Powdercrawl
      </a>
      <nav class="site-desktop-nav" aria-label="${navLabel}">
        <details class="site-places">
          <summary>${placesLabel}${icon('chevron')}</summary>
          <div>${placeGroups.map((group) => `<ul>${group.map((place) => `<li>${item(place)}</li>`).join('')}</ul>`).join('')}</div>
        </details>${otherLinks}
      </nav>
      <div class="site-header-actions">${language}</div>
      <details class="site-mobile-nav">
        <summary aria-label="${t('ナビゲーションメニュー', 'Navigation menu')}"><span aria-hidden="true"></span></summary>
        <nav aria-label="${navLabel}">
          <div role="group" aria-labelledby="site-places-label">
            <p id="site-places-label">${placesLabel}</p>
            ${placeGroups
              .flat()
              .map(({ label, route }) => item({ label, route }))
              .join('')}
          </div>${otherLinks}
        </nav>
      </details>
    </div>
  </header>`;
}
