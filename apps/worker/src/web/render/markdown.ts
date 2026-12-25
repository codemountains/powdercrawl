import { type Cell, type Closing, type Link, type Locale, type Page, stationLink, translator } from '../model';

function mdText(text: string) {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/[[\]*_|<>]/g, '\\$&')
    .replace(/[\r\n]+/g, ' ');
}

export function renderMarkdown(page: Page, url: URL, lang: Locale, closing: Closing) {
  const mdLink = ({ label, href, markdownHref }: Link) => {
    const target = new URL(markdownHref ?? href, url).href.replace(
      /[()<>|]/g,
      (c) => '%' + c.charCodeAt(0).toString(16),
    );
    return '[' + mdText(label) + '](' + target + ')';
  };
  const mdCell = (cell: Cell): string => {
    if (typeof cell === 'string') return mdText(cell);
    if ('href' in cell) return mdLink(cell);
    switch (cell.kind) {
      case 'station':
        return mdLink(stationLink(cell));
      case 'quantity':
        return cell.value + ' ' + cell.unit;
      case 'time':
        return mdText(cell.label);
      case 'annotated':
        return mdCell(cell.value) + ' · ' + mdCell(cell.note);
      case 'parts':
        return cell.parts.map(mdCell).join('');
      case 'reading': {
        const parts = [mdCell(cell.value)];
        if (cell.quality) parts.push(translator(lang)('品質 ', 'Quality ') + mdText(cell.quality));
        if (cell.source) parts.push(mdLink(cell.source));
        return parts.join(' · ');
      }
    }
  };
  const inlineLinks = (items: Link[]) => items.map(mdLink).join(' · ');
  const lines = ['# ' + mdText(page.title), '', mdText(page.description), ''];
  const t = translator(lang);
  const list = page.dataView?.markdownList;
  if (list) {
    lines.push(
      list.filtered
        ? t('この一覧は全件のうち、条件に合う一部を掲載しています。', 'This is a filtered subset of the full list.')
        : t('この一覧には全件を掲載しています。', 'This is the complete list.'),
      '',
    );
  }
  if (page.dataView) {
    const { facts, navigation } = page.dataView;
    for (const fact of facts ?? []) lines.push('- ' + mdText(fact.label) + ': ' + mdCell(fact.value));
    if (list) {
      // Escaping or encoding the placeholder would hide that it stands for an ID.
      const placeholder = '{' + list.id + '}';
      lines.push('- ' + mdText(list.label) + ': ' + new URL(list.href, url).href + placeholder);
    }
    if (facts?.length || list) lines.push('');
    if (navigation) lines.push(inlineLinks(navigation), '');
  }
  let listed = 0;
  for (const section of page.sections) {
    if (section.heading) lines.push('#'.repeat(section.headingLevel ?? 2) + ' ' + mdText(section.heading), '');
    for (const p of section.paragraphs ?? []) lines.push(mdText(p), '');
    if (section.bullets?.length) lines.push(...section.bullets.map((item) => '- ' + mdText(item)), '');
    for (const p of section.afterBullets ?? []) lines.push(mdText(p), '');
    if (section.prompt) lines.push('```text', section.prompt, '```', '');
    if (section.clients?.length)
      lines.push(
        ...section.clients.map(
          ({ title, href, description }) => '- ' + mdLink({ label: title, href }) + ': ' + mdText(description),
        ),
        '',
      );
    if (section.controls) lines.push(inlineLinks(section.controls), '');
    const row = (cells: string[]) => '| ' + cells.join(' | ') + ' |';
    if (section.markdownTable) {
      const { legend, headers, rows } = section.markdownTable;
      if (legend) lines.push(mdText(legend), '');
      listed += rows.length;
      // The ID column has the name of the MCP argument, which escaping would change.
      lines.push(row(headers), row(headers.map(() => '---')), ...rows.map((cells) => row(cells.map(mdText))), '');
    } else if (section.table) {
      const { headers, rows } = section.table;
      lines.push(row(headers.map(mdText)), row(headers.map(() => '---')));
      for (const cells of rows) lines.push(row(cells.map(mdCell)));
      lines.push('');
    }
    lines.push(...(section.links ?? []).map((item) => '- ' + mdLink(item)), '');
  }
  lines.push(mdText(closing.lead) + mdLink(closing.link), '');
  if (list) {
    lines.push(
      t('一覧の終わり（' + listed + '件）', 'End of list (' + listed + (listed === 1 ? ' entry)' : ' entries)')),
      '',
    );
  }
  return lines.join('\n');
}
