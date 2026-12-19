import { type Cell, type Link, type Locale, stationLink, translator } from '../model';

export function escapeHtml(text: string) {
  return text.replace(
    /[&<>"']/g,
    (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
  );
}

export function anchor({ label, href, current, nofollow }: Link) {
  return (
    '<a href="' +
    escapeHtml(href) +
    '"' +
    (current ? ' aria-current="page"' : '') +
    (nofollow ? ' rel="nofollow"' : '') +
    '>' +
    escapeHtml(label) +
    '</a>'
  );
}

export function renderCell(cell: Cell, lang: Locale): string {
  const t = translator(lang);
  if (typeof cell === 'string') return escapeHtml(cell);
  if ('href' in cell) return anchor(cell);
  switch (cell.kind) {
    case 'station':
      return anchor(stationLink(cell));
    case 'quantity':
      return (
        '<span class="quantity"><span class="quantity-number">' +
        cell.value +
        '</span> <span class="quantity-unit">' +
        cell.unit +
        '</span></span>'
      );
    case 'time':
      return '<time datetime="' + escapeHtml(cell.iso) + '">' + escapeHtml(cell.shortLabel ?? cell.label) + '</time>';
    case 'annotated':
      return renderCell(cell.value, lang) + '<small class="reading-notes">' + renderCell(cell.note, lang) + '</small>';
    case 'parts':
      return cell.parts.map((part) => renderCell(part, lang)).join('');
    case 'reading': {
      const notes = [];
      if (cell.quality) notes.push(t('品質 ', 'Quality ') + escapeHtml(cell.quality));
      if (cell.source) notes.push(anchor(cell.source));
      const value =
        typeof cell.value === 'string'
          ? '<span class="reading-state">' + escapeHtml(cell.value) + '</span>'
          : renderCell(cell.value, lang);
      const reading = '<strong class="reading-value">' + value + '</strong>';
      if (!notes.length) return reading;
      const info = '<small class="reading-notes">' + notes.join(' · ') + '</small>';
      if (!cell.collapseNotes) return reading + info;
      const summary = cell.source ? t('品質・データソース', 'Quality and source') : t('品質', 'Quality');
      return reading + '<details class="reading-details"><summary>' + summary + '</summary>' + info + '</details>';
    }
  }
}

export function readingPopover(
  options: {
    group: 'history' | 'ranking';
    id: string;
    titleHtml: string;
    triggerHtml: string;
    fields: Array<{ label: string; value: Cell }>;
  },
  lang: Locale,
) {
  const { group, titleHtml, triggerHtml, fields } = options;
  const id = escapeHtml(options.id);
  const triggerClass = group === 'ranking' ? 'reading-trigger ranking-trigger' : 'reading-trigger';
  const terms = fields
    .map((field) => '<div><dt>' + escapeHtml(field.label) + '</dt><dd>' + renderCell(field.value, lang) + '</dd></div>')
    .join('');
  return (
    '<button type="button" class="' +
    triggerClass +
    '" popovertarget="' +
    id +
    '" aria-haspopup="dialog" aria-labelledby="' +
    id +
    '-title">' +
    triggerHtml +
    '</button><div class="reading-popover" id="' +
    id +
    '" popover="auto" role="dialog" aria-labelledby="' +
    id +
    '-title"><p id="' +
    id +
    '-title">' +
    titleHtml +
    '</p><dl>' +
    terms +
    '</dl><button type="button" popovertarget="' +
    id +
    '" popovertargetaction="hide">' +
    translator(lang)('閉じる', 'Close') +
    '</button></div>'
  );
}
