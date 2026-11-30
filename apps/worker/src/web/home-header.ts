import { anchor, escapeHtml } from './html'
import { localPath, type Locale } from './model'
import { homeIcon } from './home-icons'

export function renderHomeHeader(lang: Locale, alternate: string) {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const path = (route: string) => localPath(route, lang)
  const navigation = [
    { label: t('観測所', 'Stations'), href: path('/stations') },
    { label: t('地域', 'Regions'), href: path('/regions') },
    { label: t('ランキング', 'Rankings'), href: path('/rankings') },
    { label: t('使い方', 'Guide'), href: path('/docs') },
    { label: t('指標と品質', 'Methodology'), href: path('/methodology') },
  ].map(anchor).join('')
  const altLang = t('en', 'ja')
  const language = `<a class="home-language" lang="${altLang}" hreflang="${altLang}" href="${escapeHtml(alternate)}">${homeIcon('globe')}${t('English', '日本語')}</a>`
  const github = `<a href="https://github.com/codemountains/powdercrawl" aria-label="${t('Powdercrawl の GitHub リポジトリ', 'Powdercrawl on GitHub')}"><img src="/clients/github.svg" alt="" width="16" height="16">GitHub</a>`
  const mcp = `<a class="home-mcp" href="${path('/docs/mcp')}">${t('MCP接続', 'Connect via MCP')}</a>`
  const actions = language + github + mcp
  const navLabel = t('メインナビゲーション', 'Main navigation')
  return `<div class="home-notice">
    <div class="home-header-frame"><p>
      <span>${t('AIで日本の積雪を調べる。', 'Explore Japan’s snow data with AI.')}</span>
      <a href="${path('/docs/mcp')}">${t('MCPの接続方法を見る', 'See the MCP setup guide')} <span aria-hidden="true">→</span></a>
    </p></div>
  </div>
  <header class="home-header">
    <div class="home-header-frame">
      <a class="home-wordmark" href="${path('/')}">
        <picture><source media="(prefers-reduced-motion: no-preference)" srcset="/powdercrawl-icon.svg"><img src="/powdercrawl-icon.png" width="28" height="28" alt=""></picture>Powdercrawl
      </a>
      <nav class="home-desktop-nav" aria-label="${navLabel}">${navigation}</nav>
      <div class="home-header-actions">${actions}</div>
      <details class="home-mobile-nav">
        <summary aria-label="${t('ナビゲーションメニュー', 'Navigation menu')}"><span aria-hidden="true"></span></summary>
        <nav aria-label="${navLabel}">${navigation}${actions}</nav>
      </details>
    </div>
  </header>`
}
