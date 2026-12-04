import { maxStationQueryLength } from '@powdercrawl/snow-data/query/filters'
import { escapeHtml } from './html'
import { homeIcon } from './home-icons'
import { renderHomeChat } from './home-chat'
import { renderHomeFaq } from './home-faq'
import { localPath, translator, type HomeContent, type Locale } from './model'

function renderPhrases(phrases: string[]) {
  return phrases.map(phrase => `<span>${escapeHtml(phrase)}</span>`).join('')
}

export function renderHome(home: HomeContent, lang: Locale) {
  const t = translator(lang)
  const path = (route: string) => localPath(route, lang)
  const connectLabel = t('Powdercrawl に接続', 'Connect Powdercrawl')
  const grokProvider = t('Grok Botの提供元 SpaceXSI', 'SpaceXSI, provider of Grok Bot')
  const description = home.descriptionLines.map(renderPhrases).join('<br>')
  const { label, headline: [opening, continuation, emphasis], instructionSteps, prompt } = home.gettingStarted
  const steps = instructionSteps.map(phrases => `<span>${renderPhrases(phrases)}</span>`).join('')
  const instructions = `<p class="wrap-phrases">${steps}</p>`
  return `<div class="home-frame">
    <div class="landing-hero">
      <div class="hero-copy">
        <span class="hero-badge" lang="en">AI-READY SNOW DATA</span>
        <h1 lang="en"><span class="headline-line">${escapeHtml(home.titleLines[0])}<em>${escapeHtml(home.titleLines[1])}</em></span> <span class="headline-line">Explore fresh snowfall across Japan.</span></h1>
        <p class="hero-description wrap-phrases">${description}</p>
      </div>
      <div class="hero-actions">
        <div class="connect">
          <button class="connect-trigger" type="button" popovertarget="connect-options" aria-labelledby="connect-label" aria-describedby="connect-logos">
            <span id="connect-logos" lang="en">
              <img src="/clients/chatgpt.svg" alt="ChatGPT" width="24" height="24">
              <img src="/clients/claude.svg" alt="Claude" width="24" height="24">
              <img src="/clients/spacex-symbol-black.svg" lang="${lang}" alt="${grokProvider}" title="${grokProvider}" width="34" height="13">
              <img src="/clients/muse.svg" alt="Muse" width="24" height="24">
            </span>
            <span id="connect-label">${connectLabel}</span>
            ${homeIcon('chevron')}
          </button>
          <ul id="connect-options" popover="auto" aria-label="${t('接続先', 'Connection options')}">
            <li><button id="agent-setup" type="button" popovertarget="agent-instructions" lang="${lang}" aria-live="polite" aria-atomic="true">
              <span data-copy-ready>${homeIcon('copy')}${t('AI エージェントで接続', 'Connect with your AI agent')}</span>
              <span data-copy-done lang="en" hidden>${homeIcon('check')}Copied</span>
            </button></li>
          </ul>
          <div id="agent-instructions" popover="auto">
            ${instructions}
            <textarea id="agent-prompt" aria-label="${t('エージェントへの指示文', 'Agent instructions')}" readonly rows="3" spellcheck="false">${escapeHtml(prompt)}</textarea>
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
    <section class="getting-started" aria-labelledby="getting-started-heading">
      <h2 id="getting-started-heading" lang="en">
        <span class="getting-started-label">${escapeHtml(label)}</span>
        <span class="headline-phrase">${escapeHtml(opening)}</span> <span class="headline-phrase">${escapeHtml(continuation)} <em>${escapeHtml(emphasis)}</em></span>
      </h2>
      ${instructions}
      <div class="prompt-snippet">
        <pre><code id="getting-started-prompt">${escapeHtml(prompt)}</code></pre>
        <button id="copy-prompt" type="button" aria-live="polite" aria-atomic="true" hidden>
          <span data-copy-ready>${homeIcon('copy')}<span class="visually-hidden">${t('コピー', 'Copy')}</span></span>
          <span data-copy-done hidden>${homeIcon('check')}<span class="visually-hidden">${t('コピー済み', 'Copied')}</span></span>
        </button>
      </div>
      <p id="copy-help" role="status" hidden>${t('指示文を選択しました。手動でコピーしてください。', 'The text is selected. Copy it manually.')}</p>
    </section>
    ${renderHomeFaq(home.faq)}
  </div>`
}
