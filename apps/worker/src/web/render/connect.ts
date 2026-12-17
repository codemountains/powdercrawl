import { type AgentClient, type ClientCard, type Locale, translator } from '../model';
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
  const t = translator(lang);
  const id = (value?: string) => (value ? ` id="${value}"` : '');
  return `<div class="prompt-snippet">
        <pre><code${id(ids.prompt)}>${escapeHtml(prompt)}</code></pre>
        <button${id(ids.button)} class="prompt-copy" type="button" aria-live="polite" aria-atomic="true" hidden>
          <span data-copy-ready>${icon('copy')}<span class="visually-hidden">${t('コピー', 'Copy')}</span></span>
          <span data-copy-done hidden>${icon('check')}<span class="visually-hidden">${t('コピー済み', 'Copied')}</span></span>
        </button>
      </div>
      <p${id(ids.help)} class="copy-help" role="status" hidden>${t('プロンプトを選択しました。手動でコピーしてください。', 'The text is selected. Copy it manually.')}</p>`;
}
