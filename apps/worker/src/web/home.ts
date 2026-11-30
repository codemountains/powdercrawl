import { anchor, escapeHtml } from './html'
import { localPath, type HomeContent, type Locale } from './model'

const paths = {
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  stations: '<path d="M19 9c0 5-7 12-7 12S5 14 5 9a7 7 0 1 1 14 0Z"/><circle cx="12" cy="9" r="2.5"/>',
  ranking: '<path d="M3 20h18M5 16v-5h3v5m3 0V4h3v12m3 0V8h3v8"/>',
  terminal: '<rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/><path d="m6.5 9 3 3-3 3m6 0h4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5"/>',
}

export function homeIcon(name: keyof typeof paths) {
  return '<svg class="icon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' + paths[name] + '</svg>'
}

export function renderHome(home: HomeContent, description: string, lang: Locale) {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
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
