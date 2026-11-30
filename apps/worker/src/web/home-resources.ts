import { homeIcon } from './home-icons'
import { anchor, escapeHtml } from './html'
import { localPath, type HomeContent, type Locale } from './model'

export function renderHomeResources(home: HomeContent, lang: Locale) {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const stationId = '48141'
  const stationPath = localPath('/stations/' + stationId, lang)
  const request = `{
  "jsonrpc": <span>"2.0"</span>,
  "id": 1,
  "method": <span>"tools/call"</span>,
  "params": {
    "name": <span>"get_latest_observations"</span>,
    "arguments": {
      "station_id": <span>"${stationId}"</span>,
      "lang": <span>"${lang}"</span>
    }
  }
}`
  const cards = home.resources.map(resource => `<article class="explore-card">
    <div class="explore-icon">${homeIcon(resource.icon)}</div>
    <h3>${escapeHtml(resource.heading)}</h3>
    ${resource.paragraphs.map(p => '<p>' + escapeHtml(p) + '</p>').join('')}
    <div class="explore-links">${resource.links.map(anchor).join('')}</div>
  </article>`).join('')

  return `<div class="sample-stage">
    <figure class="sample-window">
      <figcaption class="sample-chrome"><i aria-hidden="true"></i><span>POST /mcp</span></figcaption>
      <div class="sample-panes">
        <div class="sample-station">
          <div class="sample-station-meta">${homeIcon('stations')} ${t('観測所', 'Station')} ${stationId}</div>
          <a class="sample-station-name" href="${stationPath}">${t('白馬', 'Hakuba')}</a>
          <p>${t('MCPでこの観測所の最新の積雪深と降雪量を取得するリクエスト例です。', 'An example MCP request for the latest snow depth and snowfall at this station.')}</p>
          <a class="sample-guide" href="${localPath('/docs/mcp', lang)}">${t('MCPの接続手順', 'MCP connection guide')}</a>
        </div>
        <div class="sample-code">
          <div class="sample-code-header"><span>${t('MCP リクエスト例', 'Example MCP request')}</span><span>JSON</span></div>
          <pre><code>${request}</code></pre>
        </div>
      </div>
    </figure>
  </div>
  <nav class="station-strip" aria-label="${t('観測所の例', 'Example stations')}">
    <span>${t('観測所の例', 'Example stations')}</span>
    ${home.examples.map(anchor).join('')}
  </nav>
  <section class="explore-section" aria-labelledby="explore-heading">
    <h2 id="explore-heading">${t('観測データを', 'Explore snow ')}<span>${t('調べる', 'observations')}</span></h2>
    <div class="explore-grid">${cards}</div>
  </section>`
}
