import { escapeHtml, readingPopover, renderCell } from './html'
import { stationLink, type Cell, type Locale, type Reading, type Table } from './model'

function snowfallDetails(cell: Reading, stationName: string, published: Cell, id: string, lang: Locale, hours: number) {
  const ja = lang === 'ja'
  const amount = typeof cell.value === 'string' ? cell.value : cell.value.value + ' ' + cell.value.unit
  const label = ja ? stationName + 'の' + hours + '時間降雪量 ' + amount + ' の詳細' : stationName + ', ' + hours + '-hour snowfall ' + amount + ', details'
  const details = readingPopover({
    group: 'ranking', id, label, triggerHtml: renderCell(cell.value, lang), titleHtml: escapeHtml(label),
    fields: [
      { label: ja ? '品質' : 'Quality', value: cell.quality ?? '—' },
      { label: ja ? '鮮度' : 'Freshness', value: cell.freshness ?? '—' },
      { label: ja ? '出典' : 'Source', value: cell.source ?? '—' },
      { label: ja ? '公開時刻' : 'Published', value: published },
    ],
  }, lang)
  return details + (cell.notice ? '<small class="reading-notice">' + escapeHtml(cell.notice) + '</small>' : '')
}

export function renderRankingTable(table: Extract<Table, { presentation: 'ranking' }>, title: string, lang: Locale) {
  const ja = lang === 'ja'
  const headers = [table.headers[0], ja ? '観測所' : 'Station', table.periodHours + (ja ? '時間降雪量' : 'h snowfall')]
    .map(label => '<th scope="col">' + escapeHtml(label) + '</th>').join('')
  const rows = table.rows.map(([rank, station, amount, prefecture, published], index) => {
    const stationName = stationLink(station).label
    const stationAnchor = '<a href="' + escapeHtml(station.url) + '" aria-label="' + escapeHtml(stationName) + '">' + escapeHtml(station.name) + '</a>'
    const place = stationAnchor + ' <small class="ranking-prefecture">' + renderCell(prefecture, lang) +
      ' · ' + escapeHtml(station.number) + '</small>'
    return '<tr><td>' + renderCell(rank, lang) + '</td><th scope="row" class="ranking-station">' + place +
      '</th><td>' + snowfallDetails(amount, stationName, published, 'ranking-' + index, lang, table.periodHours) + '</td></tr>'
  }).join('')
  const name = escapeHtml(title)
  const hint = lang === 'ja' ? '降雪量を選ぶと、品質・出典・公開時刻を確認できます。' : 'Select a snowfall total for its quality, source and publication time.'
  return (rows ? '<p class="table-hint">' + hint + '</p>' : '') +
    '<div class="scroll ranking-scroll" tabindex="0" role="region" aria-label="' + name + '"><table class="ranking-readings"><caption>' +
    name + '</caption><thead><tr>' + headers + '</tr></thead><tbody>' + rows + '</tbody></table></div>'
}
