import { calendarDate, jstTime } from './data-format'
import { escapeHtml, readingPopover, renderAge, renderCell } from './html'
import type { Cell, Locale, Table } from './model'

function shortTime(cell: Cell, lang: Locale) {
  if (typeof cell !== 'object' || !('kind' in cell) || cell.kind !== 'time') return renderCell(cell, lang)
  const local = jstTime(cell.iso)
  const clock = local.slice(11, 16)
  const date = calendarDate(local, lang, false) + (!clock && lang === 'ja' ? '分' : '')
  return '<time class="history-time" datetime="' + escapeHtml(cell.iso) + '" aria-label="' + escapeHtml(cell.label) +
    '"><span>' + date + '</span>' + (clock ? ' <span>' + escapeHtml(clock) + '</span>' : '') + '</time>' + renderAge(cell, lang)
}

function historyValue(cell: Cell, lang: Locale) {
  if (typeof cell !== 'object' || !('kind' in cell) || cell.kind !== 'reading') return renderCell(cell, lang)
  const value = typeof cell.value === 'string'
    ? '<span class="reading-state">' + escapeHtml(cell.value) + '</span>'
    : renderCell(cell.value, lang)
  return value + (cell.notice ? '<small class="reading-notice">' + escapeHtml(cell.notice) + '</small>' : '')
}

export function renderHistoryTable(table: Table, title: string, lang: Locale) {
  const ja = lang === 'ja'
  const hourly = table.presentation === 'hourly'
  const columns = hourly
    ? [ja ? '日時（JST）' : 'Time (JST)', table.headers[1], table.headers[2], table.headers[3]]
    : [table.headers[0], table.headers[1], ja ? '24時間降雪量の日最大値' : 'Peak 24h snowfall']
  const heads = columns.map(label => '<th scope="col">' + escapeHtml(label) + '</th>').join('')
  const body = table.rows.map(([time, ...values], i) => {
    const id = 'history-' + table.presentation + '-' + i
    const zone = hourly ? '' : ' (JST)'
    const info = readingPopover({
      group: 'history', id, triggerHtml: shortTime(time, lang),
      titleHtml: renderCell(time, lang) + zone + (ja ? ' の詳細' : ' details'),
      fields: values.map((cell, index) => ({ label: table.headers[index + 1], value: cell })),
    }, lang)
    const readings = values.slice(0, columns.length - 1).map(cell => '<td>' + historyValue(cell, lang) + '</td>').join('')
    return '<tr><th scope="row">' + info + '</th>' + readings + '</tr>'
  }).join('')
  const name = escapeHtml(title)
  const hint = ja
    ? (hourly ? '日時' : '日付') + 'を選ぶと、品質・データソース・更新時刻を確認できます。'
    : 'Select a ' + (hourly ? 'time' : 'date') + ' to see quality, sources and update times.'
  return '<p class="table-hint">' + hint + '</p><div class="scroll history-scroll" tabindex="0" role="region" aria-label="' + name + '"><table class="history-readings"><caption>' +
    name + '</caption><thead><tr>' + heads + '</tr></thead><tbody>' + body + '</tbody></table></div>'
}
