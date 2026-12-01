import { maxStationQueryLength } from '@powdercrawl/snow-data/query/filters'
import { escapeHtml } from './html'
import { homeIcon } from './home-icons'
import { renderHomeChat } from './home-chat'
import { renderHomeFaq } from './home-faq'
import { localPath, type HomeContent, type Locale } from './model'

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
  const connectLabel = t('Powdercrawl に接続', 'Connect Powdercrawl')
  return `<div class="home-frame">
    <div class="landing-hero">
      <div class="hero-copy">
        <span class="hero-badge" lang="en">AI-READY DATA</span>
        <h1 lang="en"><span class="headline-line">${escapeHtml(home.titleLines[0])}<em>${escapeHtml(home.titleLines[1])}</em></span> <span class="headline-line">Explore fresh snowfall across Japan.</span></h1>
        <p class="hero-description">${escapeHtml(description).replace(/([。？]|\. )(?=.)/g, '$1<br>')}</p>
      </div>
      <div class="hero-actions">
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
        <div class="agent-setup">
          <button id="agent-setup" type="button" popovertarget="agent-instructions" lang="en">${homeIcon('copy')}Setup for agents</button>
          <div id="agent-instructions" popover="auto">
            <p id="agent-copy-status" role="status" data-copied="${t('コピーしました。AI エージェントに貼り付けてください。', 'Copied. Paste this into your AI agent.')}">${t('この文をコピーして、AI エージェントに貼り付けてください。', 'Copy this text and paste it into your AI agent.')}</p>
            <textarea id="agent-prompt" aria-label="${t('エージェントへの指示文', 'Agent instructions')}" readonly rows="3" spellcheck="false">${escapeHtml(home.agentPrompt)}</textarea>
          </div>
        </div>
      </div>
      <form class="station-search" role="search" method="get" action="${path('/stations')}" data-query-limit="${maxStationQueryLength}">
        ${homeIcon('search')}
        <label class="visually-hidden" for="station-query">${t('観測所名・番号・所在地・地域', 'Station name, number, address or region')}</label>
        <input type="search" id="station-query" name="q" autocomplete="off" required pattern=".*\\S.*" placeholder="${t('観測所名・番号・地名で検索', 'Search by station, number or place')}">
        <button class="send-query" type="submit" aria-label="${t('検索', 'Search')}">${homeIcon('forward')}</button>
        <div id="station-suggestions" class="station-dropdown" role="listbox" aria-label="${t('観測所の候補', 'Station suggestions')}" hidden></div>
        <p id="station-search-status" class="visually-hidden" role="status"></p>
      </form>
    </div>
    ${renderHomeChat(home.chat, lang)}
    ${renderHomeFaq(home.faq)}
  </div>`
}
