const $ = (id) => document.getElementById(id);
const { version, resorts, columns, verdicts } = JSON.parse($('payload').textContent);
const storageKey = 'pc-resorts-' + version + '-v1';
const fields = ['verdict', 'upper', 'base', 'url', 'memo'];
const verdict = $('verdict');
for (const value of verdicts) verdict.add(new Option(value, value));
const region = $('region');
const filter = $('filter');
const query = $('query');
const answers = {};
let cached = true;
let current;
let visible = [];

const lineNumber = (r, key) => r.lines.findIndex(([id]) => id === r[key]) + 1 || '';

try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
  for (const r of resorts) {
    const a = saved?.[r.id];
    if (!a || !fields.every((field) => typeof a[field] === 'string')) continue;
    if (!Array.from(verdict.options).some((option) => option.value === a.verdict)) continue;
    const valid = (n) => n === '' || (/^[1-9]\d*$/.test(n) && Number(n) <= r.lines.length);
    if (!valid(a.upper) || !valid(a.base)) continue;
    if (
      a.verdict === '候補どおり' &&
      (!a.upper || !a.base || +a.upper !== lineNumber(r, 'up') || +a.base !== lineNumber(r, 'down'))
    )
      continue;
    answers[r.id] = a;
  }
} catch {
  cached = false;
}

function link(url, title) {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.textContent = title + ' ↗';
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

function button(title, subtitle, click) {
  const item = document.createElement('button');
  item.type = 'button';
  item.textContent = title;
  if (subtitle) {
    const detail = document.createElement('span');
    detail.textContent = subtitle;
    item.append(detail);
  }
  item.onclick = click;
  return item;
}

function checked(r) {
  return answers[r.id]?.verdict;
}

function progress() {
  $('count').textContent = `回答 ${resorts.filter(checked).length} / ${resorts.length} 施設`;
  $('status').textContent =
    (cached ? '入力はこのブラウザに保存されます。' : '一時保存のみです。閉じる前にCSVを保存してください。') +
    '判定を選んだ施設だけを書き出します。';
}

function list(selected) {
  const q = query.value.trim().normalize('NFKC').toLowerCase();
  const f = filter.value;
  // Keep a freshly answered row open until the reviewer leaves it.
  visible = resorts.filter(
    (r, i) =>
      (!region.value || region.value === r.prefecture) &&
      (!f ||
        f === r.category ||
        (f === 'start' && i < 5) ||
        (f === 'open' && (!checked(r) || r === selected)) ||
        (f === 'saved' && (checked(r) || r === selected))) &&
      (r.name + r.prefecture + r.municipality + r.code + r.id).normalize('NFKC').toLowerCase().includes(q),
  );
  current = visible.includes(selected) ? selected : visible.includes(current) ? current : visible[0];
  $('hint').textContent = visible.length + ' 施設 ／ 全 ' + resorts.length + ' 施設';
  $('list').replaceChildren(
    ...visible.map((r) => {
      const item = button(
        (checked(r) ? '✓ ' : '') + r.name,
        r.prefecture + ' ' + (r.municipality || r.code) + ' · ' + (checked(r) || r.category),
        () => select(r),
      );
      if (r === current) item.setAttribute('aria-current', 'true');
      return item;
    }),
  );
  $('back').disabled = current === visible[0];
  $('next').textContent = current === visible.at(-1) ? '回答数を確認' : '次の施設へ';
  progress();
}

const height = (meters) => (meters === null ? '不明' : meters.toLocaleString('ja-JP') + ' m');

function select(selected) {
  list(selected);
  $('view').hidden = $('form').hidden = !current;
  $('empty').hidden = !!current;
  $('done').textContent = '';
  if (!current) return;

  const { id, category, prefecture, municipality, name, lines, reason, src, more, map, ref } = current;
  $('name').textContent = name;
  $('head').textContent = [category, prefecture, municipality, current.code, id].filter(Boolean).join('　');
  $('reason').textContent = reason;
  $('resources').replaceChildren(link(src, '施設資料'));
  if (more) $('resources').append(link(more, '公式サイト・コース図'));
  $('resources').append(link(map, '探索範囲の地図'));

  const upper = lineNumber(current, 'up');
  const base = lineNumber(current, 'down');
  verdict.options[1].disabled = !upper || !base;
  $('summary').textContent =
    upper && base
      ? `上部　${upper} 番　${height(lines[upper - 1][3][2])}\n山麓　${base} 番　${height(lines[base - 1][2][2])}`
      : 'この施設は端点を絞れていません。';
  if (ref.some((h) => h !== null)) $('summary').textContent += '\n公式参考　' + ref.map(height).join(' ／ ');

  for (const key of ['upper', 'base']) {
    $(key).replaceChildren(new Option('未指定', ''), ...lines.map((_, i) => new Option(i + 1 + ' 番', i + 1)));
    $(key).disabled = !lines.length;
  }
  const entry = answers[id] ?? { upper, base, url: more || src };
  for (const field of fields) $(field).value = entry[field] ?? '';
  draw(lines);
  if (lines.length) highlight(Number(entry.upper || entry.base || 1) - 1);

  const active = $('list').querySelector('[aria-current]');
  $('list').scrollTop = active.offsetTop - 50;
  if (selected && innerWidth < 701) $('view').scrollIntoView();
}

// Scale longitude at the centre latitude and fit the routes with north at the top.
function projection(lines) {
  const points = lines.flatMap((line) => line[1]);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const x = (Math.max(...xs) + Math.min(...xs)) / 2;
  const y = (Math.max(...ys) + Math.min(...ys)) / 2;
  const cos = Math.cos((y * Math.PI) / 180);
  const scale = Math.min(
    430 / Math.max(1e-6, (Math.max(...xs) - Math.min(...xs)) * cos),
    245 / Math.max(1e-6, Math.max(...ys) - Math.min(...ys)),
  );
  return ([lon, lat]) => [250 + (lon - x) * cos * scale, 150 - (lat - y) * scale];
}

function shape(parent, tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  parent.append(node);
  return node;
}

const svg = document.querySelector('svg');
function draw(lines) {
  svg.replaceChildren();
  $('routes').replaceChildren();
  $('pinlinks').replaceChildren();
  $('legend').hidden = !lines.length;
  if (!lines.length) return;
  const project = projection(lines);
  const labels = [];
  lines.forEach(([id, path, low, high, warning], i) => {
    const [ax, ay] = project(low);
    const [bx, by] = project(high);
    const mx = (ax + bx) / 2,
      my = (ay + by) / 2;
    let x = mx,
      y = my;
    // Offset overlapping labels on parallel lines, keeping a leader to each midpoint.
    for (let j = 1; j <= 28 && labels.some(([u, v]) => Math.hypot(u - x, v - y) < 24); j++) {
      x = Math.min(483, Math.max(17, mx + Math.cos(j * 2.4) * Math.sqrt(j) * 12));
      y = Math.min(284, Math.max(16, my + Math.sin(j * 2.4) * Math.sqrt(j) * 12));
    }
    labels.push([x, y]);
    const g = shape(svg, 'g', { class: warning ? 'warning' : '', stroke: 'currentColor', fill: 'currentColor' });
    const points = path.map(project).join(' ');
    shape(g, 'polyline', { points, fill: 'none', stroke: 'transparent', 'stroke-width': 13 });
    shape(g, 'polyline', { points, fill: 'none', 'stroke-width': 3 });
    shape(g, 'circle', { cx: ax, cy: ay, r: 5, fill: 'white', 'stroke-width': 2 });
    shape(g, 'circle', { cx: bx, cy: by, r: 5 });
    shape(g, 'line', { x1: mx, y1: my, x2: x, y2: y });
    shape(g, 'circle', { cx: x, cy: y, r: 11, stroke: 'white' });
    shape(g, 'text', {
      x,
      y: y + 4,
      fill: 'white',
      stroke: 'none',
      'text-anchor': 'middle',
      'font-size': 13,
      'font-weight': 700,
    }).textContent = i + 1;
    g.onclick = () => highlight(i);
    const label =
      `${i + 1} 番　${height(low[2])} → ${height(high[2])}` +
      (id === current.up ? '　上部候補' : '') +
      (id === current.down ? '　山麓候補' : '');
    $('routes').append(button(label, warning, () => highlight(i)));
  });
}

function highlight(i) {
  const [, , low, high] = current.lines[i];
  const map = ([lon, lat]) => 'https://maps.gsi.go.jp/#17/' + lat + '/' + lon + '/';
  const routes = $('routes');
  Array.from(routes.children).forEach((item, k) => {
    item.setAttribute('aria-pressed', k === i);
    svg.children[k].classList.toggle('selected', k === i);
  });
  routes.scrollTop = routes.children[i].offsetTop - 40;
  const ordered = low[2] !== null && high[2] !== null && low[2] !== high[2];
  $('pinlinks').replaceChildren(
    i + 1 + ' 番',
    link(map(high), ordered ? '高い端の地図' : '●の地図'),
    link(map(low), ordered ? '低い端の地図' : '○の地図'),
  );
}

function persist() {
  $('result').hidden = true;
  $('done').textContent = '';
  try {
    localStorage.setItem(storageKey, JSON.stringify(answers));
  } catch {
    cached = false;
  }
  if (!cached)
    window.onbeforeunload = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
}

function edit(key) {
  const before = checked(current) ?? '';
  if (key === 'verdict' && verdict.value === '候補どおり') {
    $('upper').value = lineNumber(current, 'up');
    $('base').value = lineNumber(current, 'down');
    highlight(Number($('upper').value) - 1);
  }
  if (key === 'upper' || key === 'base') {
    if (verdict.value === '候補どおり') verdict.value = '修正あり';
    if ($(key).value) highlight(Number($(key).value) - 1);
  }
  answers[current.id] = Object.fromEntries(fields.map((field) => [field, $(field).value]));
  persist();
  if (before !== verdict.value) list(current);
  else progress();
}

for (const field of fields) {
  const event = $(field).tagName === 'SELECT' ? 'change' : 'input';
  $(field).addEventListener(event, () => edit(field));
}
$('reset').onclick = () => {
  if (!confirm('選択中の施設の入力だけを消しますか？')) return;
  delete answers[current.id];
  persist();
  select(current);
};
$('back').onclick = () => select(visible[visible.indexOf(current) - 1]);
$('next').onclick = () => {
  const next = visible[visible.indexOf(current) + 1];
  if (next) select(next);
  else
    $('done').textContent =
      `表示中の ${visible.filter(checked).length} / ${visible.length} 施設に回答しました。画面上部からCSVを保存してください。`;
};

for (const p of new Set(resorts.map((r) => r.prefecture))) region.add(new Option(p, p));
for (const k of new Set(resorts.map((r) => r.category))) filter.add(new Option(k, k));
region.onchange = query.oninput = () => {
  if (filter.value === 'start') filter.value = '';
  select();
};
filter.onchange = () => {
  if (filter.value === 'start') query.value = region.value = '';
  select();
};

function quote(value) {
  const s = String(value ?? '');
  const prefix = /^\s*[+=@\-＋＝＠－]/.test(s) ? "'" : '';
  return '"' + prefix + s.replaceAll('"', '""') + '"';
}

$('export').onclick = () => {
  const answered = resorts.filter(checked);
  $('result').hidden = false;
  $('fallback').hidden = !answered.length;
  $('fallback').open = false;
  $('copyStatus').textContent = '';
  if (!answered.length) {
    $('message').textContent = 'まだ回答がありません。施設の「判定」を選んでから保存してください。';
    return;
  }
  const rows = [columns];
  for (const r of answered) {
    const { verdict, upper, base, url, memo } = answers[r.id];
    rows.push([
      version,
      r.id,
      r.prefecture,
      r.name,
      verdict,
      upper,
      base,
      r.lines[upper - 1]?.[0],
      r.lines[base - 1]?.[0],
      url,
      memo,
    ]);
  }
  const csv = rows.map((row) => row.map(quote).join(',')).join('\r\n') + '\r\n';
  $('csv').value = csv;
  $('message').textContent =
    '判定済みの ' + answered.length + ' 施設をCSVにまとめました。ダウンロード先をご確認ください。';
  const blob = new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' });
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = 'powdercrawl-answers-' + answered.length + '.csv';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
};

$('copy').onclick = async () => {
  const csv = $('csv');
  csv.select();
  try {
    await navigator.clipboard.writeText(csv.value);
    $('copyStatus').textContent = 'コピーしました。';
  } catch {
    $('copyStatus').textContent = '選択したCSVをブラウザのコピー機能でコピーしてください。';
  }
};

select();
