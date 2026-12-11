import { type Locale, localPath, translator } from '../model';
import { anchor, escapeHtml } from './html';
import { icon } from './icons';

export function renderSiteHeader(lang: Locale, alternate: string) {
  const t = translator(lang);
  const path = (route: string) => localPath(route, lang);
  // The guide comes first: most people start by connecting an AI agent. Metrics and quality is reference for
  // checking figures, so pages link to it where readings appear instead of the header.
  const navigation = [
    { label: t('使い方', 'Guide'), href: path('/docs') },
    { label: t('観測所', 'Stations'), href: path('/stations') },
    { label: t('地域', 'Areas'), href: path('/regions') },
    { label: t('ランキング', 'Rankings'), href: path('/rankings') },
  ]
    .map(anchor)
    .join('');
  const altLang = t('en', 'ja');
  const language = `<a class="site-language" lang="${altLang}" hreflang="${altLang}" href="${escapeHtml(alternate)}">${icon('globe')}${t('English', '日本語')}</a>`;
  const github = `<a href="https://github.com/codemountains/powdercrawl" aria-label="${t('Powdercrawl の GitHub リポジトリ', 'Powdercrawl on GitHub')}"><img src="/clients/github.svg" alt="" width="20" height="20">GitHub</a>`;
  const actions = language + github;
  const navLabel = t('メインナビゲーション', 'Main navigation');
  return `<header class="site-header">
    <div class="site-header-frame">
      <a class="site-wordmark" href="${path('/')}">
        <picture><source media="(prefers-reduced-motion: no-preference)" srcset="/powdercrawl-icon.svg"><img src="/powdercrawl-icon.png" width="28" height="28" alt=""></picture>Powdercrawl
      </a>
      <nav class="site-desktop-nav" aria-label="${navLabel}">${navigation}</nav>
      <div class="site-header-actions">${actions}</div>
      <details class="site-mobile-nav">
        <summary aria-label="${t('ナビゲーションメニュー', 'Navigation menu')}"><span aria-hidden="true"></span></summary>
        <nav aria-label="${navLabel}">${navigation}${actions}</nav>
      </details>
    </div>
  </header>`;
}
