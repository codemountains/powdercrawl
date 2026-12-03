import { maxStationQueryLength } from '@powdercrawl/snow-data/query/filters'
import { escapeHtml } from './html'
import { homeIcon } from './home-icons'
import { renderHomeChat } from './home-chat'
import { renderHomeFaq } from './home-faq'
import { localPath, type HomeContent, type Locale } from './model'

export function renderHome(home: HomeContent, description: string, lang: Locale) {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const path = (route: string) => localPath(route, lang)
  const connectLabel = t('Powdercrawl に接続', 'Connect Powdercrawl')
  return `<div class="home-frame">
    <div class="landing-hero">
      <div class="hero-copy">
        <span class="hero-badge" lang="en">AI-READY SNOW DATA</span>
        <h1 lang="en"><span class="headline-line">${escapeHtml(home.titleLines[0])}<em>${escapeHtml(home.titleLines[1])}</em></span> <span class="headline-line">Explore fresh snowfall across Japan.</span></h1>
        <p class="hero-description">${escapeHtml(description).replace(/([。？]|\. )(?=.)/g, '$1<br>')}</p>
      </div>
      <div class="hero-actions">
        <div class="connect">
          <button class="connect-trigger" type="button" popovertarget="connect-options" aria-labelledby="connect-label" aria-describedby="connect-logos">
            <span id="connect-logos" lang="en">
              <img class="chatgpt-logo" src="/clients/chatgpt.svg" alt="ChatGPT" width="24" height="24">
              <img src="/clients/claude.svg" alt="Claude" width="24" height="24">
              <img src="/clients/grok-bot.svg" alt="Grok Bot" width="24" height="24">
              <img src="/clients/muse.svg" alt="Muse" width="24" height="24">
            </span>
            <span id="connect-label">${connectLabel}</span>
            ${homeIcon('chevron')}
          </button>
          <ul id="connect-options" popover="auto" aria-label="${t('接続先', 'Connection options')}">
            <li><button id="agent-setup" type="button" popovertarget="agent-instructions" lang="${lang}" aria-live="polite" aria-atomic="true">
              <span id="agent-ready">${homeIcon('copy')}${t('AI エージェントで接続', 'Connect with your AI agent')}</span>
              <span id="agent-copied" lang="en" hidden>${homeIcon('check')}Copied</span>
            </button></li>
          </ul>
          <div id="agent-instructions" popover="auto">
            <p>${t('この文をコピーして、AI エージェントに貼り付けてください。', 'Copy this text and paste it into your AI agent.')}</p>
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
