import { anchor, escapeHtml } from './html'
import { localPath, type Cell, type Link, type Locale, type Page, type Section } from './model'

export function linkList(items: Link[], className = 'pills') {
  return '<ul class="' + className + '">' + items.map(item => '<li>' + anchor(item) + '</li>').join('') + '</ul>'
}

export function renderCell(cell: Cell, lang: Locale): string {
  if (typeof cell === 'string') return escapeHtml(cell)
  if ('href' in cell) return anchor(cell)
  switch (cell.kind) {
    case 'quantity': return '<span class="quantity"><span class="quantity-number">' + cell.value +
      '</span> <span class="quantity-unit">' + cell.unit + '</span></span>'
    case 'time': return '<time datetime="' + escapeHtml(cell.iso) + '">' + escapeHtml(cell.label) + '</time>'
    case 'parts': return cell.parts.map(part => renderCell(part, lang)).join('')
    case 'reading': {
      const notes = []
      if (cell.freshness) notes.push((lang === 'ja' ? '鮮度 ' : 'Freshness ') + escapeHtml(cell.freshness))
      if (cell.quality) notes.push((lang === 'ja' ? '品質 ' : 'Quality ') + escapeHtml(cell.quality))
      if (cell.source) notes.push(anchor(cell.source))
      const value = typeof cell.value === 'string'
        ? '<span class="reading-state">' + escapeHtml(cell.value) + '</span>'
        : renderCell(cell.value, lang)
      return '<strong class="reading-value">' + value + '</strong>' +
        (notes.length ? '<small class="reading-notes">' + notes.join(' · ') + '</small>' : '')
    }
  }
}

function stationSearch(section: Section, lang: Locale) {
  if (section.search === undefined) return ''
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const region = section.searchRegion ? '<input type="hidden" name="region" value="' + escapeHtml(section.searchRegion) + '">' : ''
  return '<form role="search" method="get" action="' + localPath('/stations', lang) + '"><label for="station-query">' +
    t('観測所名・番号・地域・所在地', 'Station name, number, region or address') + '</label><div class="fields"><input type="search" id="station-query" name="q" placeholder="' +
    t('例　白馬、長野県', 'e.g. Hakuba, Nagano') + '" value="' + escapeHtml(section.search) + '">' + region + '<button type="submit">' + t('検索', 'Search') + '</button></div></form>'
}

export function renderSection(section: Section, page: Page, lang: Locale) {
  const level = section.headingLevel ?? 2
  const title = escapeHtml(section.heading ?? page.title)
  const heading = section.heading ? '<h' + level + '>' + title + '</h' + level + '>' : ''
  const paragraphs = (section.paragraphs ?? []).map(p => '<p>' + escapeHtml(p) + '</p>').join('')
  let table = ''
  if (section.table) {
    const { headers, rows, rowHeader = 0 } = section.table
    const heads = headers.map(title => '<th scope="col">' + escapeHtml(title) + '</th>').join('')
    const body = rows.map(cells => '<tr>' + cells.map((cell, i) => {
      const content = renderCell(cell, lang)
      return page.dataView && i === rowHeader ? '<th scope="row">' + content + '</th>' : '<td>' + content + '</td>'
    }).join('') + '</tr>').join('')
    const caption = page.dataView ? '<caption>' + title + '</caption>' : ''
    const tableClass = section.table.presentation === 'latest' ? ' class="latest-readings"' : ''
    table = '<div class="scroll" tabindex="0" role="region" aria-label="' + title + '"><table' + tableClass + '>' + caption +
      '<thead><tr>' + heads + '</tr></thead><tbody>' + body + '</tbody></table></div>'
  }
  const controls = section.controls?.length ? linkList(section.controls, 'data-controls') : ''
  return '<section>' + heading + paragraphs + stationSearch(section, lang) + controls + table +
    (section.links?.length ? linkList(section.links) : '') + '</section>'
}
