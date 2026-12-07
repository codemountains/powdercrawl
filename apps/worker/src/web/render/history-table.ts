import { calendarDate, jstTime } from '../data-format';
import { type Cell, type Locale, type Table, translator } from '../model';
import { escapeHtml, readingPopover, renderCell } from './html';

function shortTime(cell: Cell, lang: Locale) {
  if (typeof cell !== 'object' || !('kind' in cell) || cell.kind !== 'time') return renderCell(cell, lang);
  const local = jstTime(cell.iso);
  const clock = local.slice(11, 16);
  const date = calendarDate(local, lang, false) + (clock ? '' : translator(lang)('分', ''));
  return (
    '<time class="history-time" datetime="' +
    escapeHtml(cell.iso) +
    '" aria-label="' +
    escapeHtml(cell.label) +
    '"><span>' +
    date +
    '</span>' +
    (clock ? ' <span>' + escapeHtml(clock) + '</span>' : '') +
    '</time>'
  );
}

function historyValue(cell: Cell, lang: Locale) {
  if (typeof cell !== 'object' || !('kind' in cell) || cell.kind !== 'reading') return renderCell(cell, lang);
  const value =
    typeof cell.value === 'string'
      ? '<span class="reading-state">' + escapeHtml(cell.value) + '</span>'
      : renderCell(cell.value, lang);
  return value + (cell.notice ? '<small class="reading-notice">' + escapeHtml(cell.notice) + '</small>' : '');
}

export function renderHistoryTable(table: Table, title: string, lang: Locale) {
  const t = translator(lang);
  const hourly = table.presentation === 'hourly';
  const columns = table.headers.slice(0, table.visibleColumns);
  if (hourly) columns[0] = t('日時（JST）', 'Time (JST)');
  const heads = columns.map((label) => '<th scope="col">' + escapeHtml(label) + '</th>').join('');
  const body = table.rows
    .map(([time, ...values], i) => {
      const id = 'history-' + table.presentation + '-' + i;
      const zone = hourly ? '' : ' (JST)';
      const info = readingPopover(
        {
          group: 'history',
          id,
          triggerHtml: shortTime(time, lang),
          titleHtml: renderCell(time, lang) + zone + t(' の詳細', ' details'),
          fields: values.map((cell, index) => ({ label: table.headers[index + 1], value: cell })),
        },
        lang,
      );
      const readings = values
        .slice(0, columns.length - 1)
        .map((cell) => '<td>' + historyValue(cell, lang) + '</td>')
        .join('');
      return '<tr><th scope="row">' + info + '</th>' + readings + '</tr>';
    })
    .join('');
  const name = escapeHtml(title);
  const hint = t(
    (hourly ? '日時' : '日付') + 'を選ぶと、すべての観測項目・品質・データソース・更新時刻を確認できます。',
    'Select a ' + (hourly ? 'time' : 'date') + ' to see all measurements, quality, sources and update times.',
  );
  return (
    '<p class="table-hint">' +
    hint +
    '</p><div class="scroll history-scroll" tabindex="0" role="region" aria-label="' +
    name +
    '"><table class="history-readings"><caption>' +
    name +
    '</caption><thead><tr>' +
    heads +
    '</tr></thead><tbody>' +
    body +
    '</tbody></table></div>'
  );
}
