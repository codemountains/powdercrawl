import { anchor, escapeHtml, renderCell } from './html'
import { renderHistoryTable } from './history-table'
import { renderRankingTable } from './ranking-table'
import { localPath, type Link, type Locale, type Section, type StationSearch, type Table } from './model'

export function linkList(items: Link[], className = 'pills') {
  return '<ul class="' + className + '">' + items.map(item => '<li>' + anchor(item) + '</li>').join('') + '</ul>'
}

export function stationSearch(search: StationSearch, lang: Locale) {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const region = search.region ? '<input type="hidden" name="region" value="' + escapeHtml(search.region) + '">' : ''
  return '<form role="search" method="get" action="' + localPath('/stations', lang) + '"><label for="station-query">' +
    t('観測所名・番号・地域・所在地', 'Station name, number, region or address') + '</label><div class="fields"><input type="search" id="station-query" name="q" placeholder="' +
    t('例　白馬、長野県', 'e.g. Hakuba, Nagano') + '" value="' + escapeHtml(search.term) + '">' + region + '<button type="submit">' + t('検索', 'Search') + '</button></div></form>'
}

function latestMetricColumns({ headers, rows }: Table) {
  return {
    headers: [headers[0], ...rows.map(row => row[0])],
    rows: headers.slice(1).map((field, index) => [field, ...rows.map(row => row[index + 1])]),
    rowHeader: 0,
  }
}

export function renderSection(section: Section, pageTitle: string, lang: Locale, useDataLayout: boolean) {
  const level = section.headingLevel ?? 2
  const title = escapeHtml(section.heading ?? pageTitle)
  const history = section.table?.presentation === 'hourly' || section.table?.presentation === 'daily'
  const ranking = section.table?.presentation === 'ranking' ? section.table : undefined
  const hideHeading = history || (ranking && section.controls?.length)
  const heading = section.heading ? '<h' + level + (hideHeading ? ' class="visually-hidden"' : '') + '>' + title + '</h' + level + '>' : ''
  const paragraphs = (section.paragraphs ?? []).map(p => '<p>' + escapeHtml(p) + '</p>').join('')
  let table = ''
  if (history && section.table) {
    table = renderHistoryTable(section.table, section.heading ?? pageTitle, lang)
  } else if (ranking) {
    table = renderRankingTable(ranking, section.heading ?? pageTitle, lang)
  } else if (section.table) {
    const latest = section.table.presentation === 'latest'
    const { headers, rows, rowHeader = 0 } = latest ? latestMetricColumns(section.table) : section.table
    const heads = headers.map(cell => '<th scope="col">' + renderCell(cell, lang) + '</th>').join('')
    const body = rows.map(cells => '<tr>' + cells.map((cell, i) => {
      const content = renderCell(cell, lang)
      return useDataLayout && i === rowHeader ? '<th scope="row">' + content + '</th>' : '<td>' + content + '</td>'
    }).join('') + '</tr>').join('')
    const caption = useDataLayout ? '<caption>' + title + '</caption>' : ''
    const tableClass = latest ? ' class="latest-readings"' : ''
    table = '<div class="scroll" tabindex="0" role="region" aria-label="' + title + '"><table' + tableClass + '>' + caption +
      '<thead><tr>' + heads + '</tr></thead><tbody>' + body + '</tbody></table></div>'
  }
  let controls = section.controls?.length ? linkList(section.controls, 'data-controls') : ''
  if ((history || ranking) && controls) {
    const label = ranking ? (lang === 'ja' ? '表示件数' : 'Results') : (lang === 'ja' ? '期間' : 'Period')
    controls = '<nav class="table-filter" aria-label="' + label + '"><span aria-hidden="true">' +
      label + '</span>' + controls + '</nav>'
  }
  const id = section.id ? ' id="' + escapeHtml(section.id) + '"' : ''
  return '<section' + id + '>' + heading + paragraphs + controls + table +
    (section.links?.length ? linkList(section.links) : '') + '</section>'
}
