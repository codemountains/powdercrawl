import { escapeHtml } from './html'
import { homeIcon } from './home-icons'
import { renderHomeResources } from './home-resources'
import { localPath, rankingPath, type HomeContent, type Locale } from './model'

const clients = [
  { name: 'ChatGPT', asset: 'chatgpt' },
  { name: 'Claude', asset: 'claude' },
  { name: 'Cursor', asset: 'cursor' },
]

function clientMark(asset: string) {
  return '<span class="client-mark client-' + asset + '"><img src="/clients/' + asset + '.svg" width="18" height="18" alt=""></span>'
}

export function renderHome(home: HomeContent, description: string, lang: Locale) {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const path = (route: string) => localPath(route, lang)
  const routes = [
    { name: t('観測所', 'Stations'), icon: 'stations', href: path('/stations') },
    { name: t('地域', 'Regions'), icon: 'globe', href: path('/regions') },
    { name: t('ランキング', 'Rankings'), icon: 'ranking', href: path(rankingPath) },
  ] as const
  const shortcuts = routes.map(route => '<a href="' + route.href + '">' + homeIcon(route.icon) + route.name + '</a>').join('')
  const connectLabel = t('Powdercrawl に接続', 'Connect Powdercrawl')
  return `<div class="home-frame">
    <div class="landing-hero">
      <div class="survey-grid" aria-hidden="true"></div>
      <div class="hero-paper" aria-hidden="true"><i></i><i></i></div>
      <div class="hero-copy">
        <a class="data-source" href="${path('/methodology')}">${t('気象庁の積雪観測データ', 'Snow observations from JMA')}<span>${homeIcon('chevron')}</span></a>
        <h1><span class="headline-line">${t('<span class="headline-phrase">日本各地の</span><span class="headline-phrase">積雪データから、</span>', 'Explore snow across Japan.')}</span><span class="headline-line">${escapeHtml(home.titleLines[0])}<em>${escapeHtml(home.titleLines[1])}</em></span></h1>
        <p class="hero-description">${escapeHtml(description).replace(/(。|\. )(?=.)/g, '$1<br>')} <a href="${path('/docs')}">${t('使い方を見る', 'Read the guide')}</a></p>
      </div>
      <div class="hero-actions">
        <a class="primary-action" href="${path('/stations')}">${t('観測所を探す', 'Explore stations')}</a>
        <div class="connect">
          <button class="connect-trigger" type="button" popovertarget="connect-options">
            <span class="client-stack" aria-hidden="true">${clients.map(client => clientMark(client.asset)).join('')}</span>
            ${connectLabel}${homeIcon('chevron')}
          </button>
          <ul id="connect-options" popover="auto" aria-label="${t('接続先', 'Connection options')}">
            ${clients.map(client => '<li><button type="button" disabled>' + clientMark(client.asset) + client.name + '</button></li>').join('')}
            <li><button type="button" disabled>${homeIcon('terminal')}${t('その他のMCPクライアント', 'Other MCP clients')}</button></li>
          </ul>
        </div>
      </div>
      <div class="search-desk">
        <form class="station-search" role="search" method="get" action="${path('/stations')}">
          <div class="query-row">
            ${homeIcon('globe')}
            <label class="visually-hidden" for="station-query">${t('観測所名・番号・地域', 'Station name, number or region')}</label>
            <input type="search" id="station-query" name="q" placeholder="${t('観測所名・番号・地域で検索', 'Search by station, number or region')}">
          </div>
          <div class="query-tools">
            <nav class="query-links" aria-label="${t('データを開く', 'Browse data')}">${shortcuts}</nav>
            <details class="query-menu">
              <summary>${t('観測データ', 'Browse data')}${homeIcon('chevron')}</summary>
              <nav aria-label="${t('閲覧先', 'Data pages')}">${shortcuts}</nav>
            </details>
            <button class="send-query" type="submit" aria-label="${t('検索', 'Search')}">${homeIcon('forward')}</button>
          </div>
        </form>
      </div>
    </div>
    ${renderHomeResources(home, lang)}
  </div>`
}
