import type { HomeSectionHeading } from '../model';
import { escapeHtml } from '../render/html';

/** The heading every home section below the hero shares: an uppercase label above an English headline. */
export function renderSectionHeading(
  id: string,
  { label, headline: [opening, continuation, emphasis] }: HomeSectionHeading,
) {
  return `<h2 id="${id}" class="section-heading" lang="en">
        <span class="section-label">${escapeHtml(label)}</span>
        <span class="headline-phrase">${escapeHtml(opening)}</span> <span class="headline-phrase">${escapeHtml(continuation)} <em>${escapeHtml(emphasis)}</em></span>
      </h2>`;
}
