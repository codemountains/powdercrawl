import { nearbySnowPath } from '@powdercrawl/snow-data/query';
import { maxStationQueryLength } from '@powdercrawl/snow-data/query/filters';
import { agentClients, type HomeContent, type Locale, linkedAgentClients, localPath, translator } from '../model';
import { clientLink, clientLogo, renderPromptSnippet } from '../render/connect';
import { anchor, escapeHtml } from '../render/html';
import { icon } from '../render/icons';
import { renderHomeChat } from './chat';
import { renderDepthRace } from './depth-race';
import { renderHomeFaq } from './faq';
import { renderSectionHeading } from './heading';

function renderPhrases(phrases: string[]) {
  return phrases.map((phrase) => `<span>${escapeHtml(phrase)}</span>`).join('');
}

export function renderHome(home: HomeContent, lang: Locale) {
  const t = translator(lang);
  const path = (route: string) => localPath(route, lang);
  const connectLabel = t('Powdercrawl に接続', 'Connect Powdercrawl');
  const logos = Object.values(agentClients)
    .map((client) => clientLogo(client, client.logoLabel ?? client.name))
    .join('');
  const clientLinks = linkedAgentClients(home.agentUrls)
    .map((client) => `<li>${clientLink(client)}</li>`)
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
      promptLabel: t('AI エージェント接続用のプロンプト', 'AI agent connection prompt'),
      instructions,
      prompt,
    },
    {
      id: 'webmcp',
      label: t('WebMCP で接続', 'Connect with WebMCP'),
      promptLabel: t('WebMCP 観測所検索用のプロンプト', 'WebMCP station search prompt'),
      instructions: `<p>${t('次のプロンプトをコピーして、WebMCP 対応のブラウザエージェントに貼り付けてください。', 'Copy this prompt and paste it into a browser agent that supports WebMCP.')}</p>`,
      prompt: home.webMcpPrompt,
    },
  ];
  const promptButtons = connectionPrompts
    .map(({ id, label }) => {
      return `<li><button id="${id}-setup" type="button" popovertarget="${id}-instructions" lang="${lang}" aria-live="polite" aria-atomic="true">
      <span data-copy-ready>${icon('copy')}${label}</span>
      <span data-copy-done hidden>${icon('check')}${t('プロンプトをコピーしました', 'Prompt copied')}</span>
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
  const searches = [
    {
      target: 'station',
      id: 'station',
      icon: icon('station'),
      name: t('観測所', 'Stations'),
      label: t('観測所名・番号・所在地・地域', 'Station name, number, address or region'),
      placeholder: t('観測所名・地名で検索', 'Search by station name or place'),
      attributes: `action="${path('/stations')}" data-query-limit="${maxStationQueryLength}"`,
      extra: `<div id="station-suggestions" class="station-dropdown" role="listbox" aria-label="${t('観測所の候補', 'Station suggestions')}" hidden></div>
        <p id="station-search-status" class="visually-hidden" role="status"></p>`,
    },
    {
      target: 'ski_resort',
      id: 'ski-resort',
      icon: icon('lift'),
      name: t('スキー場', 'Ski resorts'),
      label: t('スキー場名', 'Ski resort name in Japanese'),
      placeholder: t('スキー場名で検索', 'Ski resort name in Japanese'),
      attributes: `action="${path(nearbySnowPath)}"`,
      extra: '<input type="hidden" name="kind" value="ski_resort">',
    },
    {
      target: 'mountain',
      id: 'mountain',
      icon: icon('mountain'),
      name: t('山', 'Mountains'),
      label: t('山名', 'Mountain name'),
      placeholder: t('山名で検索', 'Search by mountain name'),
      attributes: `action="${path(nearbySnowPath)}"`,
      extra: '<input type="hidden" name="kind" value="mountain">',
    },
  ] as const;
  const searchForms = searches
    .map(
      ({ target, id, label, placeholder, attributes, extra }) =>
        `<form id="${id}-search" class="search-form" data-target="${target}" role="search" aria-labelledby="${id}-label" method="get" ${attributes}>
          ${icon('search')}
          <label class="visually-hidden" for="${id}-query">${label}</label>
          <span class="query-field">
            <input type="search" id="${id}-query" name="q" autocomplete="off" required pattern=".*\\S.*" placeholder="${placeholder}">
            <span class="query-typing" data-examples="${escapeHtml(JSON.stringify(queryExamples[target]))}" aria-hidden="true" hidden></span>
          </span>
          ${extra}
        </form>`,
    )
    .join('');
  const searchOptions = searches
    .map(
      ({ target, id, icon, name }, i) =>
        `<label><input type="radio" name="target" value="${target}"${i ? '' : ' checked'}><span>${icon}<span id="${id}-label">${name}</span></span></label>`,
    )
    .join('');
  const searchButtons = searches
    .map(
      ({ target, id }) =>
        `<button class="send-query" type="submit" form="${id}-search" data-target="${target}" aria-label="${t('検索', 'Search')}">${icon('forward')}</button>`,
    )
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
      ${renderPromptSnippet(prompt, lang, { prompt: 'getting-started-prompt', button: 'copy-prompt', help: 'copy-help' })}
      <p class="getting-started-guide">${anchor(home.gettingStarted.guide)}</p>
    </section>
    ${renderDepthRace()}
    <section class="station-finder" aria-labelledby="station-finder-heading">
      ${renderSectionHeading('station-finder-heading', home.stationSearch)}
      <p class="wrap-phrases">${renderPhrases(home.stationSearch.descriptionPhrases)}</p>
      <div class="search-box">
        ${searchForms}
        <div class="search-controls">
          <fieldset class="search-target">
            <legend class="visually-hidden">${t('検索対象', 'Search for')}</legend>
            ${searchOptions}
          </fieldset>
          ${searchButtons}
        </div>
      </div>
    </section>
    ${renderHomeFaq(home.faq)}
    <div class="home-snowflake"><canvas width="800" height="800" aria-hidden="true"></canvas></div>
  </div>`;
}
