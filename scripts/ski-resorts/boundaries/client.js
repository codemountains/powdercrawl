const $ = (id) => document.getElementById(id);
const { version, columns, resorts, all } = JSON.parse($('payload').textContent);
const storageKey = (r) => 'pc-boundary-edits-' + location.pathname + '-' + (r.version ?? version) + '-' + r.id;
const slots = [1, 2];
const roles = {
  1: { label: '上部', pin: '上', color: '#17549d' },
  2: { label: '山麓', pin: '麓', color: '#ab4206' },
};
const fields = [...slots.flatMap((i) => ['lon' + i, 'lat' + i]), 'verdict', 'url', 'memo'];
const changes = new Map();
let cached = true;
let current;
let visible = [];
let target;
let endpoints;
let view;
let photo;
let relief;

function initial(r) {
  const a = { verdict: '', memo: '', url: r.evidence || r.src };
  for (const i of slots) {
    const p = r.points[i - 1];
    a['lon' + i] = String(p?.[0] ?? '');
    a['lat' + i] = String(p?.[1] ?? '');
  }
  return a;
}
const answer = (r) => changes.get(r.id) ?? initial(r);

// Drafts belong to one version of one resort, even when the list filter changes.
for (const r of resorts) {
  try {
    const a = JSON.parse(localStorage.getItem(storageKey(r)));
    if (
      a &&
      Object.keys(a).length === fields.length &&
      fields.every((f) => typeof a[f] === 'string') &&
      Array.from($('verdict').options).some((o) => o.value === a.verdict)
    )
      changes.set(r.id, a);
  } catch {
    cached = false;
  }
}

function inside([w, s, e, n], [lon, lat]) {
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

const blank = (a, i) => !a['lon' + i] && !a['lat' + i];

function point(r, a, i) {
  const coords = [a['lon' + i], a['lat' + i]];
  if (!coords.every((v) => /^\d+(\.\d+)?$/.test(v))) return null;
  const p = coords.map(Number);
  return inside(r.bounds, p) ? p : null;
}

function knownHeight(r, pos) {
  return r.points.find(([x, y]) => pos[0] === x && pos[1] === y)?.[2];
}

function validUrl(value) {
  if (!/^https?:\/\/\S+$/i.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password;
}

function problem(r, a) {
  if (!a) return '';
  if (!a.verdict) return '変更があります。判定を選ぶか、この施設の変更を取り消してください。';
  if (a.verdict === '確定') {
    const upper = point(r, a, 1);
    const base = point(r, a, 2);
    if (!upper || !base) return '探索範囲内で上部と山麓の両方を指定してください。';
    if (upper[0] === base[0] && upper[1] === base[1]) return '上部と山麓には別の地点を指定してください。';
    const top = knownHeight(r, upper);
    const bottom = knownHeight(r, base);
    if (Number.isFinite(top) && Number.isFinite(bottom) && top <= bottom)
      return '上部には山麓より標高の高い地点を指定してください。';
  }
  if (a.verdict === '対象外' && r.status !== 'excluded' && !a.memo) return '対象外の理由をメモに記入してください。';
  if ((a.url || a.verdict !== '保留') && !validUrl(a.url))
    return '根拠URLを https:// または http:// から入力してください。';
  return '';
}

// Work in world coordinates so the photo tiles, paths and click positions share a projection.
const rad = Math.PI / 180;
const project = ([lon, lat]) => [(lon + 180) / 360, (1 - Math.asinh(Math.tan(lat * rad)) / Math.PI) / 2];
const canvas = $('map');
const ctx = canvas.getContext('2d');
const width = canvas.width / 2,
  height = canvas.height / 2;
ctx.scale(2, 2);
function viewport([w, s, e, n]) {
  const [x1, y1] = project([w, n]),
    [x2, y2] = project([e, s]);
  const scale = Math.min((width - 48) / (x2 - x1), (height - 48) / (y2 - y1));
  const left = (x1 + x2 - width / scale) / 2,
    top = (y1 + y2 - height / scale) / 2;
  const pixel = ([x, y]) => [(x - left) * scale, (y - top) * scale];
  return {
    scale,
    left,
    top,
    pixel,
    position: (p) => pixel(project(p)),
    coords: (x, y) => [
      (left + x / scale) * 360 - 180,
      Math.atan(Math.sinh((1 - 2 * (top + y / scale)) * Math.PI)) / rad,
    ],
  };
}

// Build the shaded contour layer once per resort. No elevation tiles are fetched here.
function terrain(r) {
  if (!r.relief) return null;
  const { width: cols, height: rows, data } = r.relief;
  const grid = new DataView(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer);
  const dem = Float32Array.from({ length: cols * rows }, (_, i) => {
    const z = grid.getInt16(2 * i, true);
    return z === -32768 ? NaN : z;
  });
  const valid = dem.filter(Number.isFinite);
  if (!valid.length || cols < 2 || rows < 2) return null;
  const min = Math.min(...valid),
    max = Math.max(...valid);
  const interval = [5, 10, 20, 25, 50, 100, 200].find((step) => step * 22 >= max - min) ?? 250;
  const [w, s, e, n] = r.bounds;
  const [left, top] = view.position([w, n]),
    [right, bottom] = view.position([e, s]);
  const layer = document.createElement('canvas');
  layer.width = Math.max(2, Math.round(2 * (right - left)));
  layer.height = Math.max(2, Math.round(2 * (bottom - top)));
  const surface = layer.getContext('2d');
  const pixels = surface.createImageData(layer.width, layer.height);
  const dx = (cols - 1) / (layer.width - 1),
    dy = (rows - 1) / (layer.height - 1);
  const metres = (111200 * (n - s)) / (layer.height - 1);
  // Central differences smooth normals across cells. Light comes from the north-west.
  const illumination = dem.map((z, k) => {
    const at = (index) => (Number.isFinite(dem[index]) ? dem[index] : z);
    const gx = (((k % cols === cols - 1 ? z : at(k + 1)) - (k % cols === 0 ? z : at(k - 1))) * dx) / 2;
    const gy = ((at(k + cols) - at(k - cols)) * dy) / 2;
    const light = (0.5 * (gx + gy) + Math.SQRT1_2 * metres) / Math.sqrt(gx * gx + gy * gy + metres * metres);
    return Math.max(-58, 106 * (light - Math.SQRT1_2));
  });
  for (let y = 0; y < layer.height; y++) {
    const j = Math.min(rows - 2, Math.floor(y * dy)),
      v = y * dy - j;
    for (let x = 0; x < layer.width; x++) {
      const i = Math.min(cols - 2, Math.floor(x * dx)),
        u = x * dx - i;
      const k = j * cols + i;
      const a = dem[k],
        b = dem[k + 1],
        c = dem[k + cols],
        d = dem[k + cols + 1];
      const north = a + (b - a) * u,
        south = c + (d - c) * u;
      const z = north + (south - north) * v;
      if (!Number.isFinite(z)) continue;
      // Scale the distance to the nearest contour by local grade for a uniform line weight.
      const gx = ((b - a) * (1 - v) + (d - c) * v) * dx,
        gy = (south - north) * dy;
      const gradient = Math.sqrt(gx * gx + gy * gy);
      const level = Math.round(z / interval);
      const line = gradient === 0 ? 0 : Math.max(0, 1 - Math.abs(z - level * interval) / (gradient * 1.45));
      const topLight = illumination[k] * (1 - u) + illumination[k + 1] * u;
      const bottomLight = illumination[k + cols] * (1 - u) + illumination[k + cols + 1] * u;
      const shade = topLight * (1 - v) + bottomLight * v - line * (level % 5 === 0 ? 78 : 46);
      const h = (z - min) / Math.max(1, max - min);
      const p = 4 * (y * layer.width + x);
      pixels.data[p] = 171 + 69 * h + shade;
      pixels.data[p + 1] = 211 + 14 * h + shade;
      pixels.data[p + 2] = 202 - 13 * h + shade;
      pixels.data[p + 3] = 255;
    }
  }
  surface.putImageData(pixels, 0, 0);
  return {
    layer,
    min,
    max,
    interval,
    nearest: ([lon, lat]) =>
      dem[Math.round(((n - lat) * (rows - 1)) / (n - s)) * cols + Math.round(((lon - w) * (cols - 1)) / (e - w))],
  };
}

function background() {
  photo = null;
  $('photoStatus').textContent = '';
  if (!$('photo').checked) return;
  const { scale, left, top, pixel } = view;
  const z = Math.min(18, Math.max(14, Math.ceil(Math.log2(scale / 256))));
  const size = 2 ** z;
  const x0 = Math.floor(left * size),
    y0 = Math.floor(top * size);
  const right = Math.ceil((left + width / scale) * size),
    bottom = Math.ceil((top + height / scale) * size);
  let remaining = (right - x0) * (bottom - y0);
  if (remaining > 48) {
    $('photoStatus').textContent = '広域のため、上の航空写真リンクで確認してください。';
    return;
  }
  $('photoStatus').textContent = '国土地理院の航空写真を読み込んでいます…';
  const layer = document.createElement('canvas');
  layer.width = canvas.width;
  layer.height = canvas.height;
  const tiles = layer.getContext('2d');
  photo = layer;
  let failed = false;
  for (let y = y0; y < bottom; y++)
    for (let x = x0; x < right; x++) {
      const image = new Image();
      image.onload = image.onerror = (event) => {
        if (photo !== layer) return;
        if (event.type === 'load') {
          const [a, b] = pixel([x / size, y / size]).map((v) => Math.round(2 * v));
          const [c, d] = pixel([(x + 1) / size, (y + 1) / size]).map((v) => Math.round(2 * v));
          tiles.drawImage(image, a, b, c - a, d - b);
          draw();
        } else failed = true;
        remaining--;
        if (!remaining)
          $('photoStatus').textContent = failed ? '取得できない写真があります。地理院地図で確認してください。' : '';
      };
      image.src = 'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/' + z + '/' + x + '/' + y + '.jpg';
    }
}

function mapLink([lon, lat], z = 17) {
  return 'https://maps.gsi.go.jp/#' + z + '/' + lat + '/' + lon + '/';
}

function draw() {
  const a = answer(current);
  const [w, s, e, n] = current.bounds;
  ctx.clearRect(0, 0, width, height);
  const [x, y] = view.position([w, n]),
    [right, bottom] = view.position([e, s]);
  if (relief) ctx.drawImage(relief.layer, x, y, right - x, bottom - y);
  if (photo) ctx.drawImage(photo, 0, 0, width, height);
  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 2;
  ctx.strokeStyle = photo ? '#118c97' : '#637a91';
  ctx.strokeRect(x, y, right - x, bottom - y);
  ctx.setLineDash([]);
  ctx.beginPath();
  for (const line of current.lines) {
    line.forEach((p, i) => {
      const [px, py] = view.position(p);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
  }
  ctx.strokeStyle = '#ffffffd9';
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.strokeStyle = '#425d74';
  ctx.lineWidth = 2;
  ctx.stroke();
  for (const p of endpoints) {
    const [u, v] = view.position(p);
    ctx.beginPath();
    ctx.arc(u, v, 5, 0, 2 * Math.PI);
    ctx.fillStyle = 'white';
    ctx.fill();
    ctx.stroke();
  }
  for (const i of slots) {
    const pos = point(current, a, i);
    const link = $('height' + i);
    link.hidden = !pos;
    $('remove' + i).disabled = blank(a, i);
    if (!pos) continue;
    link.href = mapLink(pos);
    const exact = knownHeight(current, pos);
    const z = exact ?? relief?.nearest(pos);
    link.textContent = Number.isFinite(z) ? (Number.isFinite(exact) ? '' : '約') + z + ' m' : '地図 ↗';
    const [u, v] = view.position(pos);
    ctx.beginPath();
    ctx.arc(u, v, 14, 0, 2 * Math.PI);
    ctx.fillStyle = roles[i].color;
    ctx.fill();
    ctx.strokeStyle = 'white';
    ctx.stroke();
    ctx.fillStyle = 'white';
    ctx.font = 'bold 17px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(roles[i].pin, u, v);
  }
}

function pick(index) {
  target = index;
  for (const i of slots) {
    $('pick' + i).setAttribute('aria-pressed', i === index);
    $('row' + i).classList.toggle('selected', i === index);
  }
  $('guide').textContent = '図をクリックして' + roles[index].label + 'を指定するか、座標を直接入力してください。';
}
for (const i of slots) {
  const { label, color } = roles[i];
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'pick' + i;
  button.textContent = label;
  button.setAttribute('aria-label', label + 'を指定');
  button.onclick = () => pick(i);
  $('picks').append(button);
  const row = $('pointRow').content.firstElementChild.cloneNode(true);
  row.id = 'row' + i;
  for (const el of [row, button]) el.style.setProperty('--pin', color);
  row.querySelector('strong').textContent = label;
  const [lon, lat] = row.querySelectorAll('input');
  lon.id = 'lon' + i;
  lat.id = 'lat' + i;
  lon.setAttribute('aria-label', label + '経度');
  lat.setAttribute('aria-label', label + '緯度');
  lon.onfocus = lat.onfocus = () => pick(i);
  const link = row.querySelector('a');
  link.id = 'height' + i;
  link.title = label + 'を地理院地図で開く';
  const remove = row.querySelector('button');
  remove.id = 'remove' + i;
  remove.setAttribute('aria-label', label + 'を削除');
  remove.onclick = () => {
    lon.value = lat.value = '';
    pick(i);
    edit();
  };
  $('points').append(row);
}
$('swap').onclick = () => {
  for (const axis of ['lon', 'lat']) {
    const upper = $(axis + '1');
    const base = $(axis + '2');
    [upper.value, base.value] = [base.value, upper.value];
  }
  edit();
};
$('photo').onchange = () => {
  background();
  draw();
};
canvas.onclick = (e) => {
  const box = canvas.getBoundingClientRect();
  const x = ((e.clientX - box.left) * width) / box.width,
    y = ((e.clientY - box.top) * height) / box.height;
  let coords = view.coords(x, y).map((v) => Number(v.toFixed(6)));
  if ($('snap').checked) {
    let nearest = (10 * width) / box.width;
    for (const p of endpoints) {
      const [u, v] = view.position(p);
      const distance = Math.hypot(u - x, v - y);
      if (distance < nearest) {
        nearest = distance;
        coords = p;
      }
    }
  }
  if (!inside(current.bounds, coords)) {
    $('guide').textContent = '破線の内側を選んでください。';
    return;
  }
  const added = blank(answer(current), target);
  $('lon' + target).value = coords[0];
  $('lat' + target).value = coords[1];
  edit();
  const next = slots.find((i) => blank(answer(current), i));
  pick(added && next ? next : target);
};

function progress() {
  $('count').textContent = '変更 ' + changes.size + ' ／ 全 ' + resorts.length + ' 施設';
  $('status').textContent =
    (cached ? '入力はブラウザに下書き保存します。' : '一時保存のみです。閉じる前にCSVを保存してください。') +
    '回答CSVには変更分だけを書き出します。マスターCSVに取り込むまで未反映です。';
}

function label(r) {
  if (r.status === 'needs_review') return '要確認';
  if (r.status === 'excluded') return '対象外';
  const origin = r.status === 'estimated' ? '自動推定' : r.method === 'boundary' ? '手動' : '登録済み';
  return r.committed ? '確定済み・' + origin : origin + '・未コミット';
}

function draftLabel(r) {
  const a = changes.get(r.id);
  if (!a) return '';
  return '未反映・' + (problem(r, a) ? '入力中' : a.verdict === '確定' ? '採用' : a.verdict);
}

function subtitle(r) {
  return [r.prefecture, r.municipality, label(r), draftLabel(r)].join(' ').trim();
}

function feedback() {
  const a = changes.get(current.id);
  $('feedback').textContent = problem(current, a);
  $('reset').disabled = !a;
  $('editStatus').hidden = !a;
  $('editStatus').textContent = draftLabel(current);
  const values = a ?? initial(current);
  const [upper, base] = slots.map((i) => point(current, values, i));
  $('swap').disabled = !upper || !base || (upper[0] === base[0] && upper[1] === base[1]);
  $('heightNotice').textContent = '';
  if ($('swap').disabled || a?.verdict === '対象外' || a?.verdict === '保留') return;
  const top = knownHeight(current, upper);
  const bottom = knownHeight(current, base);
  if (Number.isFinite(top) && Number.isFinite(bottom)) return;
  if ((top ?? relief?.nearest(upper)) <= (bottom ?? relief?.nearest(base)))
    $('heightNotice').textContent = '概算では上部が山麓より高くありません。位置を確認してください。';
}

function matches(r, f) {
  if (f === 'verified') return r.committed;
  if (f === 'uncommitted') return !r.committed && ['estimated', 'verified'].includes(r.status);
  if (f === 'dirty') return changes.has(r.id);
  if (f === '保留') return changes.get(r.id)?.verdict === f;
  return !f || r.status === f;
}

function select(selected) {
  const previous = current;
  const q = $('query').value.trim().normalize('NFKC').toLowerCase(),
    f = $('filter').value;
  visible = resorts.filter(
    (r) =>
      (!$('region').value || r.prefecture === $('region').value) &&
      matches(r, f) &&
      (r.name + r.prefecture + r.municipality + r.code + r.id).normalize('NFKC').toLowerCase().includes(q),
  );
  current = visible.includes(selected) ? selected : visible.includes(previous) ? previous : visible[0];
  if (current !== previous) $('photo').checked = false;
  $('view').hidden = $('form').hidden = !current;
  $('empty').hidden = !!current;
  if (!resorts.length) $('empty').textContent = '境界確認が必要な施設はありません。';
  $('hint').textContent = visible.length + ' 施設 ／ 全 ' + resorts.length + ' 施設';
  $('list').replaceChildren(
    ...visible.map((r) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = r.id;
      button.textContent = r.name;
      button.onclick = () => select(r);
      if (current === r) button.setAttribute('aria-current', 'true');
      const detail = document.createElement('span');
      detail.textContent = subtitle(r);
      button.toggleAttribute('data-changed', changes.has(r.id));
      button.append(detail);
      return button;
    }),
  );
  progress();
  photo = null;
  if (!current) return;
  $(current.id).parentElement.scrollTop = $(current.id).offsetTop - 45;
  $('back').disabled = visible.indexOf(current) === 0;
  $('next').disabled = current === visible.at(-1);
  $('head').textContent = [current.prefecture, current.municipality, current.id].join('　');
  $('currentStatus').textContent = label(current);
  $('currentStatus').dataset.status = current.committed ? 'verified' : current.status;
  $('name').textContent = current.name;
  $('reason').textContent = current.reason;
  $('source').hidden = !validUrl(current.src);
  if (!$('source').hidden) $('source').href = current.src;
  view = viewport(current.bounds);
  if (current !== previous) relief = terrain(current);
  $('reliefKey').hidden = !relief;
  if (relief) {
    $('low').textContent = relief.min + ' m';
    $('high').textContent = relief.max + ' m';
    $('spacing').textContent = '等高線 ' + relief.interval + ' m間隔';
  }
  $('terrain').href = mapLink(view.coords(width / 2, height / 2), 15);
  $('aerial').href = $('terrain').href + '&base=seamlessphoto&ls=seamlessphoto&disp=1';
  $('marks').hidden = !current.marks?.length;
  $('marks').replaceChildren('地図上の名称');
  for (const mark of current.marks ?? []) {
    const link = document.createElement('a');
    link.href = mapLink(mark.position);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = mark.name + ' ↗';
    $('marks').append(link);
  }
  endpoints = current.lines
    .flatMap((line) => (line.length ? [line[0], line.at(-1)] : []))
    .filter((p) => inside(current.bounds, p));
  $('routesCount').textContent = current.lines.length
    ? '索道 ' + current.lines.length + ' 本　○ 末端'
    : '索道データなし';
  $('snap').disabled = !endpoints.length;
  const a = answer(current);
  for (const f of fields) $(f).value = a[f];
  feedback();
  pick(slots.find((i) => blank(a, i)) ?? 1);
  background();
  draw();
  if (selected && innerWidth < 701) $('view').scrollIntoView();
}

function edit() {
  const a = Object.fromEntries(fields.map((f) => [f, $(f).value.trim()]));
  const original = initial(current);
  const changed = fields.some((f) => a[f] !== original[f]);
  if (changed) changes.set(current.id, a);
  else changes.delete(current.id);
  feedback();
  $(current.id).lastChild.textContent = subtitle(current);
  $(current.id).toggleAttribute('data-changed', changed);
  $('result').hidden = true;
  try {
    if (changed) localStorage.setItem(storageKey(current), JSON.stringify(a));
    else localStorage.removeItem(storageKey(current));
  } catch {
    cached = false;
    window.onbeforeunload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
  }
  progress();
  draw();
}

for (const f of fields) $(f).addEventListener(f === 'verdict' ? 'change' : 'input', edit);
$('reset').onclick = () => {
  if (!confirm('選択中の施設の変更を取り消しますか？')) return;
  const a = initial(current);
  for (const f of fields) $(f).value = a[f];
  edit();
  select(current);
};
$('back').onclick = () => select(visible[visible.indexOf(current) - 1]);
$('next').onclick = () => select(visible[visible.indexOf(current) + 1]);
for (const p of [...new Set(resorts.map((r) => r.prefecture))].sort((a, b) => a.localeCompare(b, 'ja')))
  $('region').add(new Option(p, p));
$('region').onchange = $('filter').onchange = $('query').oninput = () => select();
$('filter').value = all ? '' : 'needs_review';

function quote(cell) {
  const text = String(cell);
  const prefix = /^\s*[+＠@=\-＋＝－]/.test(text) ? "'" : '';
  return '"' + prefix + text.replaceAll('"', '""') + '"';
}

$('export').onclick = () => {
  const rows = [columns];
  $('result').hidden = false;
  $('fallback').hidden = true;
  $('fallback').open = false;
  $('copied').textContent = '';
  for (const r of resorts) {
    const a = changes.get(r.id);
    if (!a) continue;
    const error = problem(r, a);
    if (error) {
      $('query').value = $('region').value = $('filter').value = '';
      select(r);
      $('message').textContent = r.name + '　' + error;
      return;
    }
    const coordinates = a.verdict === '確定' ? [a.lon1, a.lat1, a.lon2, a.lat2] : ['', '', '', ''];
    rows.push([r.version ?? version, r.id, r.name, a.verdict, ...coordinates, a.url, a.memo]);
  }
  if (rows.length === 1) {
    $('message').textContent = '変更はありません。判定を選ぶと、変更した施設だけを書き出せます。';
    return;
  }
  const csv = rows.map((row) => row.map(quote).join(',')).join('\r\n') + '\r\n';
  $('csv').value = csv;
  $('fallback').hidden = false;
  $('message').textContent = rows.length - 1 + ' 施設の回答をまとめました。ダウンロード先をご確認ください。';
  const link = document.createElement('a');
  link.download = 'powdercrawl-boundaries-' + (rows.length - 1) + '.csv';
  link.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};
$('copy').onclick = async () => {
  $('csv').select();
  try {
    await navigator.clipboard.writeText($('csv').value);
    $('copied').textContent = 'コピーしました。';
  } catch {
    $('copied').textContent = '選択した内容をコピーしてください。';
  }
};

select();
