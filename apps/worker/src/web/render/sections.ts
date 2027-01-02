import { type Link, type Locale, type Section, type Table, translator } from '../model';
import { renderClientCard, renderPromptSnippet } from './connect';
import { renderHistoryTable } from './history-table';
import { anchor, escapeHtml, renderCell } from './html';
import { renderNearbySnowForm } from './nearby-snow';
import { renderRankingTable } from './ranking-table';
import { renderSearchBox } from './search';

export function linkList(items: Link[], className = 'pills') {
  return '<ul class="' + className + '">' + items.map((item) => '<li>' + anchor(item) + '</li>').join('') + '</ul>';
}

function latestMetricColumns({ headers, rows }: Table) {
  return {
    headers: [headers[0], ...rows.map((row) => row[0])],
    rows: headers.slice(1).map((field, index) => [field, ...rows.map((row) => row[index + 1])]),
    rowHeader: 0,
  };
}

export function renderSection(section: Section, pageTitle: string, lang: Locale) {
  const level = section.headingLevel ?? 2;
  const title = escapeHtml(section.heading ?? pageTitle);
  const history = section.table?.presentation === 'hourly' || section.table?.presentation === 'daily';
  const ranking = section.table?.presentation === 'ranking' ? section.table : undefined;
  const hideHeading = history || (ranking && section.controls?.length);
  const heading = section.heading
    ? '<h' + level + (hideHeading ? ' class="visually-hidden"' : '') + '>' + title + '</h' + level + '>'
    : '';
  const toParagraphs = (texts: string[] = []) => texts.map((p) => '<p>' + escapeHtml(p) + '</p>').join('');
  const paragraphs =
    toParagraphs(section.paragraphs) +
    (section.bullets?.length
      ? '<ul class="questions" role="list">' +
        section.bullets.map((item) => '<li>' + escapeHtml(item) + '</li>').join('') +
        '</ul>'
      : '') +
    toParagraphs(section.afterBullets);
  const prompt = section.prompt ? renderPromptSnippet(section.prompt, lang) : '';
  const clients = section.clients?.length
    ? '<ul class="client-cards">' +
      section.clients.map((card) => '<li>' + renderClientCard(card) + '</li>').join('') +
      '</ul>'
    : '';
  let table = '';
  if (history && section.table) {
    table = renderHistoryTable(section.table, section.heading ?? pageTitle, lang);
  } else if (ranking) {
    table = renderRankingTable(ranking, section.heading ?? pageTitle, lang);
  } else if (section.table) {
    const latest = section.table.presentation === 'latest';
    const stacked = section.table.presentation === 'stacked';
    const { headers, rows, rowHeader = 0 } = latest ? latestMetricColumns(section.table) : section.table;
    const heads = headers.map((cell) => '<th scope="col">' + renderCell(cell, lang) + '</th>').join('');
    const body = rows
      .map(
        (cells) =>
          '<tr>' +
          cells
            .map((cell, i) => {
              const content = renderCell(cell, lang);
              if (i === rowHeader) return '<th scope="row">' + content + '</th>';
              if (!stacked) return '<td>' + content + '</td>';
              const label = '<span class="cell-label" aria-hidden="true">' + renderCell(headers[i], lang) + '</span>';
              return '<td>' + label + '<span>' + content + '</span></td>';
            })
            .join('') +
          '</tr>',
      )
      .join('');
    let tableClass = '';
    if (latest) tableClass = ' class="latest-readings"';
    if (section.table.presentation === 'pressure') tableClass = ' class="pressure-temperatures"';
    if (stacked) tableClass = ' class="stacked"';
    table =
      '<div class="scroll" tabindex="0" role="region" aria-label="' +
      title +
      '"><table' +
      tableClass +
      '><caption>' +
      title +
      '</caption><thead><tr>' +
      heads +
      '</tr></thead><tbody>' +
      body +
      '</tbody></table></div>';
  }
  let controls = section.search
    ? renderSearchBox(section.search, lang)
    : section.nearbySnowForm
      ? renderNearbySnowForm(section.nearbySnowForm, lang)
      : section.controls?.length
        ? linkList(section.controls, 'data-controls')
        : '';
  if ((history || ranking) && controls) {
    const t = translator(lang);
    const label = ranking ? t('表示件数', 'Results') : t('期間', 'Period');
    controls =
      '<nav class="table-filter" aria-label="' +
      label +
      '"><span aria-hidden="true">' +
      label +
      '</span>' +
      controls +
      '</nav>';
  }
  const id = section.id ? ' id="' + escapeHtml(section.id) + '"' : '';
  return (
    '<section' +
    id +
    '>' +
    heading +
    paragraphs +
    prompt +
    clients +
    controls +
    table +
    (section.links?.length ? linkList(section.links) : '') +
    '</section>'
  );
}
