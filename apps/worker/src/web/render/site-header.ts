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
  const languageName = t('English', '日本語');
  const language = `<a class="site-language" lang="${altLang}" aria-label="${languageName}" hreflang="${altLang}" href="${escapeHtml(alternate)}">${icon('languages')}<span>${languageName}</span></a>`;
  const themeButton = (showLabel: boolean) => `<button class="site-theme" type="button" hidden
    data-dark-label="${t('ダークモードに切り替え', 'Switch to dark mode')}"
    data-light-label="${t('ライトモードに切り替え', 'Switch to light mode')}">
    <span>${icon('moon')}${showLabel ? t('ダークモード', 'Dark mode') : ''}</span>
    <span>${icon('sun')}${showLabel ? t('ライトモード', 'Light mode') : ''}</span>
  </button>`;
  const navLabel = t('メインナビゲーション', 'Main navigation');
  return `<header class="site-header">
    <div class="site-header-frame">
      <a class="site-wordmark" href="${path('/')}">
        <picture><source media="(prefers-reduced-motion: no-preference)" srcset="/powdercrawl-icon.svg"><img src="/powdercrawl-icon.png" width="28" height="28" alt=""></picture>Powdercrawl
      </a>
      <nav class="site-desktop-nav" aria-label="${navLabel}">${navigation}</nav>
      <div class="site-header-actions">${language}${themeButton(false)}</div>
      <details class="site-mobile-nav">
        <summary aria-label="${t('ナビゲーションメニュー', 'Navigation menu')}"><span aria-hidden="true"></span></summary>
        <nav aria-label="${navLabel}">${navigation}<div class="site-mobile-actions">${themeButton(true)}</div></nav>
      </details>
    </div>
  </header>`;
}
