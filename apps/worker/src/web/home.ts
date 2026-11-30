import { anchor, escapeHtml } from './html'
import { localPath, type HomeContent, type Locale } from './model'

const paths = {
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  stations: '<path d="M19 9c0 5-7 12-7 12S5 14 5 9a7 7 0 1 1 14 0Z"/><circle cx="12" cy="9" r="2.5"/>',
  ranking: '<path d="M3 20h18M5 16v-5h3v5m3 0V4h3v12m3 0V8h3v8"/>',
  terminal: '<rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/><path d="m6.5 9 3 3-3 3m6 0h4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5"/>',
  chat: '<path d="M20 11a8 8 0 0 1-8 8c-1.4 0-2.6-.3-3.7-.8L4 20l1.2-4A8 8 0 1 1 20 11Z"/><path d="M8 10h8m-8 3h5"/>',
  spark: '<path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M5.6 18.4 18.4 5.6"/>',
  cursor: '<path d="m4 3 5.4 17 3.8-6.2 6.8-2.5L4 3Z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
}

export function homeIcon(name: keyof typeof paths) {
  return '<svg class="icon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' + paths[name] + '</svg>'
}

export function renderHome(home: HomeContent, description: string, lang: Locale) {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const clients = [
    { name: 'ChatGPT', icon: 'chat' },
    { name: 'Claude', icon: 'spark' },
    { name: 'Cursor', icon: 'cursor' },
    { name: t('その他のMCPクライアント', 'Other MCP clients'), icon: 'terminal' },
  ] as const
  const clientMark = (icon: typeof clients[number]['icon']) => '<span class="client-mark ' + icon + '">' + homeIcon(icon) + '</span>'
  const connectLabel = t('Powdercrawl に接続', 'Connect Powdercrawl')
  const cards = home.resources.map(resource => `<section class="resource">
      <div class="resource-icon">${homeIcon(resource.icon)}</div>
      <h2>${escapeHtml(resource.heading)}</h2>
      ${resource.paragraphs.map(text => '<p>' + escapeHtml(text) + '</p>').join('')}
      <div class="resource-links">${resource.links.map(anchor).join('')}</div>
    </section>`).join('')
  return `<div class="landing-frame">
    <div class="landing-hero">
      <img class="ridgeline" src="/powder-ridgeline.webp" width="1500" height="500" alt="">
      <div class="hero-content">
        <a class="data-source" href="${localPath('/methodology', lang)}">${homeIcon('layers')}${t('気象庁の積雪観測データ', 'Snow observations from JMA')}</a>
        <h1>${escapeHtml(home.titleLines[0])}<span>${escapeHtml(home.titleLines[1])}</span></h1>
        <p class="hero-description">${escapeHtml(description).replace(/(。|\. )(?=.)/g, '$1<br>')}</p>
        <div class="connect">
          <button class="connect-trigger" type="button" popovertarget="connect-options">
            <span class="client-stack" aria-hidden="true">${clients.slice(0, 3).map(client => clientMark(client.icon)).join('')}</span>
            ${connectLabel}${homeIcon('chevron')}
          </button>
          <ul id="connect-options" popover="auto" aria-label="${t('接続先', 'Connection options')}">
            ${clients.map(client => '<li><button type="button" disabled>' + clientMark(client.icon) + escapeHtml(client.name) + '</button></li>').join('')}
          </ul>
        </div>
        <form class="station-search" role="search" method="get" action="${localPath('/stations', lang)}">
          ${homeIcon('search')}
          <label class="visually-hidden" for="station-query">${t('観測所名・番号・地域', 'Station name, number or region')}</label>
          <input type="search" id="station-query" name="q" placeholder="${t('観測所名・番号・地域で検索', 'Find a station')}">
          <button type="submit">${t('検索', 'Search')}</button>
        </form>
        <div class="station-examples"><span>${t('観測所の例', 'Try a station')}</span>${home.examples.map(anchor).join('')}</div>
      </div>
    </div>
    <div class="resource-grid">${cards}</div>
  </div>`
}
