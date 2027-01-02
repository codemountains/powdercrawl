import {
  forecastPath,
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
}

export function renderSiteHeader(
  lang: Locale,
  path: string,
  alternate: string,
  avalancheRoute?: string,
  forecastEnabled = false,
) {
  const t = translator(lang);
  const regional = '/rankings#areas';
  const groups: { label: string; items: NavigationItem[] }[] = [
    {
      label: t('ランキング', 'Rankings'),
      items: [
        { label: t('全国ランキング', 'National rankings'), route: '/rankings' },
        { label: t('時間帯別ランキング', 'Time-window rankings'), route: snowfallTotalsPath },
        { label: t('地域別ランキング', 'Regional rankings'), route: regional },
      ],
    },
    {
      label: t('各地の雪', 'Local snow'),
      items: [
        { label: t('スキー場', 'Ski resorts'), route: '/ski-resorts' },
        { label: t('山', 'Mountains'), route: '/mountains' },
        { label: t('地域', 'Areas'), route: '/regions' },
      ],
    },
    {
      label: t('観測・予報', 'Weather'),
      items: [
        ...(forecastEnabled
          ? [
              { label: t('気象マップ', 'Weather map'), route: weatherMapPath },
              { label: t('地点予報', 'Point forecasts'), route: forecastPath },
            ]
          : []),
        { label: t('衛星積雪域マップ', 'Satellite snow cover'), route: snowCoverPath },
        { label: t('地上観測', 'Surface observations'), route: '/stations' },
        { label: t('高層観測', 'Upper air'), route: '/upper-air' },
      ],
    },
  ];
  const direct: NavigationItem[] = [
    ...(avalancheRoute ? [{ label: t('雪崩情報', 'Avalanche'), route: avalancheRoute }] : []),
    { label: t('使い方', 'Guide'), route: '/docs' },
  ];
  const ranking = matchSnowfallRanking(path);
  const section = ranking?.region
    ? regional
    : ranking
      ? '/rankings'
      : path === weatherMapPath
        ? path
        : '/' + path.split('/')[1];
  const item = ({ label, route }: NavigationItem) => {
    const current = route === path ? ' aria-current="page"' : route === section ? ' aria-current="true"' : '';
    return `<a href="${localPath(route, lang)}"${current}>${label}</a>`;
  };
  const otherLinks = direct.map(item).join('');
  const altLang = t('en', 'ja');
  const languageName = t('English', '日本語');
  const language = `<a class="site-language" lang="${altLang}" title="${languageName}" aria-label="${languageName}" hreflang="${altLang}" href="${escapeHtml(alternate)}">${icon('languages')}</a>`;
  const navLabel = t('メインナビゲーション', 'Main navigation');
  return `<header class="site-header">
    <div class="site-header-frame">
      <a class="site-wordmark" href="${localPath('/', lang)}">
        <picture><source media="(prefers-reduced-motion: no-preference)" srcset="/powdercrawl-icon.svg"><img src="/powdercrawl-icon.png" width="28" height="28" alt=""></picture>Powdercrawl
      </a>
      <nav class="site-desktop-nav" aria-label="${navLabel}">
        ${groups
          .map(
            ({ label, items }) => `<details class="site-dropdown" name="site-menu">
          <summary>${label}${icon('chevron')}</summary>
          <ul>${items.map((entry) => `<li>${item(entry)}</li>`).join('')}</ul>
        </details>`,
          )
          .join('')}${otherLinks}
      </nav>
      <div class="site-header-actions">${language}</div>
      <details class="site-mobile-nav">
        <summary aria-label="${t('ナビゲーションメニュー', 'Navigation menu')}"><span aria-hidden="true"></span></summary>
        <nav aria-label="${navLabel}">
          ${groups
            .map(
              ({ label, items }) => `<details>
            <summary>${label}${icon('chevron')}</summary>
            ${items.map(item).join('')}
          </details>`,
            )
            .join('')}${otherLinks}
        </nav>
      </details>
    </div>
  </header>`;
}
