import { maxStationQueryLength } from '@powdercrawl/snow-data/query/filters';
import { type HomeContent, type Locale, localPath, translator } from '../model';
import { escapeHtml } from '../render/html';
import { icon } from '../render/icons';
import { renderHomeChat } from './chat';
import { renderHomeFaq } from './faq';
import { renderSectionHeading } from './heading';

function renderPhrases(phrases: string[]) {
  return phrases.map((phrase) => `<span>${escapeHtml(phrase)}</span>`).join('');
}

function clientLogo(asset: string, size: number, alt = '') {
  return `<img src="/clients/${asset}.svg" alt="${alt}" width="${size}" height="${size}">`;
}

export function renderHome(home: HomeContent, lang: Locale) {
  const t = translator(lang);
  const path = (route: string) => localPath(route, lang);
  const connectLabel = t('Powdercrawl に接続', 'Connect Powdercrawl');
  const clients = [
    { name: 'ChatGPT', asset: 'openai', logoLabel: 'OpenAI', size: 40, url: home.agentUrls.chatgpt },
    { name: 'Claude', asset: 'claude', size: 20, url: home.agentUrls.claude },
    { name: 'Muse', asset: 'muse', size: 20, url: home.agentUrls.muse },
  ];
  const logos = clients
    .map((client) => clientLogo(client.asset, client.size, client.logoLabel ?? client.name))
    .join('');
  const clientLinks = clients
    .map(({ name, asset, size, url }) => {
      const href = url?.trim();
      if (!href || !/^https:\/\//i.test(href) || !URL.canParse(href)) return '';
      return `<li><a href="${escapeHtml(href)}" target="_blank" rel="noopener" lang="en">${clientLogo(asset, size)}${name}${icon('external')}</a></li>`;
    })
    .join('');
  const description = home.descriptionLines.map(renderPhrases).join('<br>');
  const { instructionSteps, prompt } = home.gettingStarted;
  const { queryExamples } = home.stationSearch;
  const steps = instructionSteps.map((phrases) => `<span>${renderPhrases(phrases)}</span>`).join('');
  const instructions = `<p class="wrap-phrases">${steps}</p>`;
  const connectionPrompts = [
    {
      id: 'agent',
      label: t('AI エージェントで接続', 'Connect with your AI agent'),
      promptLabel: t('AI エージェント接続用の指示文', 'AI agent connection prompt'),
      instructions,
      prompt,
    },
    {
      id: 'webmcp',
      label: t('WebMCP で接続', 'Connect with WebMCP'),
      promptLabel: t('WebMCP 観測所検索用の指示文', 'WebMCP station search prompt'),
      instructions: `<p>${t('次の指示文をコピーして、WebMCP 対応のブラウザエージェントに貼り付けてください。', 'Copy this prompt and paste it into a browser agent that supports WebMCP.')}</p>`,
      prompt: home.webMcpPrompt,
    },
  ];
  const promptButtons = connectionPrompts
    .map(({ id, label }) => {
      return `<li><button id="${id}-setup" type="button" popovertarget="${id}-instructions" lang="${lang}" aria-live="polite" aria-atomic="true">
      <span data-copy-ready>${icon('copy')}${label}</span>
      <span data-copy-done lang="en" hidden>${icon('check')}Copied</span>
    </button></li>`;
    })
    .join('');
  const promptDialogs = connectionPrompts
    .map(({ id, instructions, prompt, promptLabel }) => {
      return `<div id="${id}-instructions" class="connection-instructions" popover="auto">
      ${instructions}
      <textarea id="${id}-prompt" aria-label="${promptLabel}" readonly rows="3" spellcheck="false">${escapeHtml(prompt)}</textarea>
    </div>`;
    })
    .join('');
  return `<div class="home-frame">
    <div class="landing-hero">
      <div class="hero-scene" aria-hidden="true"></div>
      <div class="hero-copy">
        <span class="hero-label" lang="en">AI-READY SNOW DATA</span>
        <h1 lang="en"><span class="headline-line">${escapeHtml(home.titleLines[0])}<em>${escapeHtml(home.titleLines[1])}</em></span> <span class="headline-line">Explore fresh snowfall across Japan.</span></h1>
        <p class="hero-description wrap-phrases">${description}</p>
      </div>
      <div class="hero-actions">
        <div class="connect">
          <button class="connect-trigger" type="button" popovertarget="connect-options" aria-labelledby="connect-label" aria-describedby="connect-logos">
            <span id="connect-logos" lang="en">${logos}</span>
            <span id="connect-label">${connectLabel}</span>
            ${icon('chevron')}
          </button>
          <ul id="connect-options" popover="auto" aria-label="${t('接続先', 'Connection options')}">
            ${clientLinks}
            ${promptButtons}
          </ul>
          ${promptDialogs}
        </div>
      </div>
    </div>
    ${renderHomeChat(home.chat, lang)}
    <section class="getting-started" aria-labelledby="getting-started-heading">
      ${renderSectionHeading('getting-started-heading', home.gettingStarted)}
      ${instructions}
      <div class="prompt-snippet">
        <pre><code id="getting-started-prompt">${escapeHtml(prompt)}</code></pre>
        <button id="copy-prompt" type="button" aria-live="polite" aria-atomic="true" hidden>
          <span data-copy-ready>${icon('copy')}<span class="visually-hidden">${t('コピー', 'Copy')}</span></span>
          <span data-copy-done hidden>${icon('check')}<span class="visually-hidden">${t('コピー済み', 'Copied')}</span></span>
        </button>
      </div>
      <p id="copy-help" role="status" hidden>${t('指示文を選択しました。手動でコピーしてください。', 'The text is selected. Copy it manually.')}</p>
    </section>
    <section class="station-finder" aria-labelledby="station-finder-heading">
      ${renderSectionHeading('station-finder-heading', home.stationSearch)}
      <p class="wrap-phrases">${renderPhrases(home.stationSearch.descriptionPhrases)}</p>
      <form class="station-search" role="search" method="get" action="${path('/stations')}" data-query-limit="${maxStationQueryLength}">
        ${icon('search')}
        <label class="visually-hidden" for="station-query">${t('観測所名・番号・所在地・地域', 'Station name, number, address or region')}</label>
        <span class="station-query-field">
          <input type="search" id="station-query" name="q" autocomplete="off" required pattern=".*\\S.*" placeholder="${t('観測所名・地名で検索', 'Search by station name or place')}">
          <span class="station-query-typing" data-examples="${escapeHtml(JSON.stringify(queryExamples))}" aria-hidden="true" hidden></span>
        </span>
        <button class="send-query" type="submit" aria-label="${t('検索', 'Search')}">${icon('forward')}</button>
        <div id="station-suggestions" class="station-dropdown" role="listbox" aria-label="${t('観測所の候補', 'Station suggestions')}" hidden></div>
        <p id="station-search-status" class="visually-hidden" role="status"></p>
      </form>
    </section>
    ${renderHomeFaq(home.faq)}
  </div>`;
}
