import { escapeHtml, renderCell } from './html'
import type { Cell, Locale, Table } from './model'

const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function shortTime(cell: Cell, lang: Locale) {
  if (typeof cell !== 'object' || !('kind' in cell) || cell.kind !== 'time') return renderCell(cell, lang)
  // The shared timestamp label is already in JST, including observations spanning a UTC date boundary.
  const month = Number(cell.label.slice(5, 7))
  const day = Number(cell.label.slice(8, 10))
  const date = lang === 'ja' ? month + '月' + day + '日' : monthNames[month - 1] + ' ' + day
  const clock = cell.label.slice(11, 16)
  return '<time class="history-time" datetime="' + escapeHtml(cell.iso) + '" aria-label="' + escapeHtml(cell.label) +
    '"><span>' + date + '</span>' + (clock ? ' <span>' + escapeHtml(clock) + '</span>' : '') + '</time>'
}

function historyValue(cell: Cell, lang: Locale) {
  if (typeof cell !== 'object' || !('kind' in cell) || cell.kind !== 'reading') return renderCell(cell, lang)
  const value = typeof cell.value === 'string'
    ? '<span class="reading-state">' + escapeHtml(cell.value) + '</span>'
    : renderCell(cell.value, lang)
  return value + (cell.historyNotice ? '<small class="history-notice">' + escapeHtml(cell.historyNotice) + '</small>' : '')
}

export function renderHistoryTable(table: Table, title: string, lang: Locale) {
  const ja = lang === 'ja'
  const hourly = table.presentation === 'hourly'
  const columns = hourly
    ? [ja ? '日時（JST）' : 'Time (JST)', table.headers[1], ja ? '1時間降雪量' : '1h snowfall', ja ? '24時間降雪量' : '24h snowfall']
    : [table.headers[0], table.headers[1], ja ? '24時間降雪量の日最大値' : 'Peak 24h snowfall']
  const heads = columns.map(label => '<th scope="col">' + escapeHtml(label) + '</th>').join('')
  const body = table.rows.map(([time, ...values], i) => {
    const id = 'history-' + table.presentation + '-' + i
    const timeLabel = typeof time === 'object' && 'kind' in time && time.kind === 'time' ? time.label : ''
    const zone = hourly ? '' : ' (JST)'
    const detailLabel = timeLabel + zone + (ja ? 'の詳細' : ' details')
    const details = values.map((cell, index) => '<div><dt>' + escapeHtml(table.headers[index + 1]) +
      '</dt><dd>' + renderCell(cell, lang) + '</dd></div>').join('')
    const info = '<button type="button" class="history-trigger" popovertarget="' + id +
      '" aria-haspopup="dialog" aria-label="' + escapeHtml(detailLabel) + '">' +
      shortTime(time, lang) + '</button><div class="history-popover" id="' + id + '" popover="auto" role="dialog" aria-labelledby="' + id +
      '-title"><p id="' + id + '-title">' + renderCell(time, lang) + zone + (ja ? ' の詳細' : ' details') + '</p><dl>' + details +
      '</dl><button type="button" popovertarget="' + id + '" popovertargetaction="hide">' + (ja ? '閉じる' : 'Close') + '</button></div>'
    const readings = values.slice(0, columns.length - 1).map(cell => '<td>' + historyValue(cell, lang) + '</td>').join('')
    return '<tr><th scope="row">' + info + '</th>' + readings + '</tr>'
  }).join('')
  const name = escapeHtml(title)
  const hint = ja
    ? (hourly ? '日時' : '日付') + 'を選ぶと、品質・出典・更新時刻を確認できます。'
    : 'Select a ' + (hourly ? 'time' : 'date') + ' to see quality, sources and update times.'
  return '<p class="history-hint">' + hint + '</p><div class="scroll history-scroll" tabindex="0" role="region" aria-label="' + name + '"><table class="history-readings"><caption>' +
    name + '</caption><thead><tr>' + heads + '</tr></thead><tbody>' + body + '</tbody></table></div>'
}
