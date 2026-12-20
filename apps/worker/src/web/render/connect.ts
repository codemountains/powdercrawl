import { type AgentClient, type ClientCard, type Locale, type Section, translator } from '../model';
import { escapeHtml } from './html';
import { icon } from './icons';

export function clientLogo({ asset, size }: AgentClient, alt = '') {
  return `<img src="/clients/${asset}.svg" alt="${escapeHtml(alt)}" width="${size}" height="${size}">`;
}

export function clientLink(client: AgentClient & { href: string }) {
  return `<a href="${escapeHtml(client.href)}" target="_blank" rel="noopener" lang="en">${clientLogo(client)}${escapeHtml(client.name)}${icon('external')}</a>`;
}

export function renderClientCard(card: ClientCard) {
  return `<a class="client-card" href="${escapeHtml(card.href)}" target="_blank" rel="noopener">
        <span class="client-card-top"><span class="client-logo">${clientLogo({ ...card, size: card.size * 1.4 })}</span>${icon('external')}</span>
        <strong>${escapeHtml(card.title)}</strong>
        <span class="client-card-description">${escapeHtml(card.description)}</span>
        <span class="client-card-action">${escapeHtml(card.action)}${icon('chevron')}</span>
      </a>`;
}

export function renderPromptSnippet(
  prompt: string,
  lang: Locale,
  ids: { prompt?: string; button?: string; help?: string } = {},
) {
  return `<div class="prompt-snippet">
        <pre><code${id(ids.prompt)}>${escapeHtml(prompt)}</code></pre>
        ${copyButton(lang, { buttonId: ids.button })}
      </div>
      ${copyHelp(lang, ids.help)}`;
}

export function renderQuestions(questions: Section['questions'], lang: Locale) {
  if (!questions?.length) return '';
  return (
    '<ul class="questions" role="list">' +
    questions
      .map(
        (text, index) =>
          `<li>
      <div class="question-row">
        <p>${escapeHtml(text)}</p>
        ${copyButton(lang, { question: index + 1 })}
      </div>
      ${copyHelp(lang)}
    </li>`,
      )
      .join('') +
    '</ul>'
  );
}

function id(value?: string) {
  return value ? ` id="${value}"` : '';
}

function copyButton(lang: Locale, { buttonId, question }: { buttonId?: string; question?: number }) {
  const t = translator(lang);
  const ready = question ? t(`質問${question}をコピー`, `Copy question ${question}`) : t('コピー', 'Copy');
  const done = question
    ? t(`質問${question}をコピーしました`, `Copied question ${question}`)
    : t('コピー済み', 'Copied');
  return `<button${id(buttonId)} class="prompt-copy" type="button" aria-live="polite" aria-atomic="true" hidden>
          <span data-copy-ready>${icon('copy')}<span class="visually-hidden">${ready}</span></span>
          <span data-copy-done hidden>${icon('check')}<span class="visually-hidden">${done}</span></span>
        </button>`;
}

function copyHelp(lang: Locale, helpId?: string) {
  const t = translator(lang);
  return `<p${id(helpId)} class="copy-help" role="status" hidden>${t('テキストを選択しました。手動でコピーしてください。', 'The text is selected. Copy it manually.')}</p>`;
}
