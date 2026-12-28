import { addProtocol, Map as LibreMap, Marker, NavigationControl, ScaleControl } from './maplibre/maplibre-gl.mjs';
import { colors, missingTile, snowTile } from './palette.js';
import { setupSearch } from './search.js';

const root = document.querySelector('.viirs');
const app = root.hasAttribute('data-app');
const origin = new URL(import.meta.url).origin;
const api = origin + '/api/snow-cover';
const select = root.querySelector('select');
const reset = root.querySelector('button');
const result = root.querySelector('.viirs-result');
const warning = root.querySelector('.viirs-warning');
const unavailable = document.querySelector('.viirs-unavailable');
const canvas = root.querySelector('.viirs-map');
canvas.style.backgroundColor = colors.water;
for (const [name, color] of Object.entries(colors)) {
  root.querySelector('.viirs-' + name).style.setProperty('--swatch', color);
}

const japanBounds = [122, 20, 154, 46];
// Keep the same frame from northern Hokkaido through southern Nagano when comparing days.
const skiRegionBounds = [134.6, 34.8, 146.2, 45.8];
const tileGrid = { tileSize: 512, minzoom: 2, maxzoom: 9 };
const pointZoom = 9;
const t = (ja, en) => (root.lang === 'en' ? en : ja);
const failedTiles = new Set();
let warningMessage = '';
let map, pin, current, pending, selectedPoint;

const resetSearch = setupSearch(root.querySelector('.viirs-search'), t, (point) => {
  map.jumpTo({ center: [point.longitude, point.latitude], zoom: pointZoom });
  void load(select.value, point);
});

// MapLibre treats HTTP 404 as a sparse pyramid and silently tries parent tiles.
// Only a valid transparent PNG should reveal the ocean background.
addProtocol('viirs', async ({ url }, { signal }) => {
  const path = url.slice('viirs://'.length);
  try {
    const response = await fetch(api + '/' + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    if (!response.ok) throw new Error('Tile unavailable');
    const data = await snowTile(await response.arrayBuffer());
    if (!signal.aborted && failedTiles.delete(path)) updateWarning();
    return { data, cacheControl: response.headers.get('Cache-Control') };
  } catch (error) {
    if (signal.aborted || !path.startsWith(current?.date + '/')) throw error;
    failedTiles.add(path);
    updateWarning();
    return { data: await createImageBitmap(missingTile), cacheControl: 'max-age=60' };
  }
});

function style(date) {
  return {
    version: 8,
    sources: {
      cover: {
        type: 'raster',
        tiles: ['viirs://' + date + '/{z}/{x}/{y}.png'],
        bounds: japanBounds,
        ...tileGrid,
      },
    },
    layers: [
      { id: 'water', type: 'background', paint: { 'background-color': colors.water } },
      {
        id: 'cover',
        source: 'cover',
        type: 'raster',
        paint: { 'raster-resampling': 'nearest', 'raster-fade-duration': 0 },
      },
    ],
  };
}

// DOM labels work without a glyph server or a vector tile worker in the host sandbox.
async function labels(view) {
  const stations = await fetch(origin + '/viirs/stations.json').then((response) => response.json());
  if (map !== view) return;
  const cities = [
    '札幌',
    '東京',
    '長野',
    '大阪',
    '福岡',
    '那覇',
    '仙台',
    '新潟',
    '青森',
    '釧路',
    '広島',
    '金沢',
    '鹿児島',
  ];
  const rank = (name) => (cities.includes(name) ? cities.indexOf(name) : cities.length);
  stations.sort(([a], [b]) => rank(a) - rank(b));
  const markers = [];
  function draw() {
    for (const marker of markers) marker.remove();
    markers.length = 0;
    const extent = view.getBounds();
    const points = [];
    for (const [ja, en, lon, lat] of stations) {
      if (!extent.contains([lon, lat]) || (view.getZoom() < 6 && !cities.includes(ja))) continue;
      const { x, y } = view.project([lon, lat]);
      const width = t(ja.length * 13, en.length * 8);
      if (x < width / 2 + 4 || x > canvas.clientWidth - width / 2 - 4 || y < 6 || y > canvas.clientHeight - 24)
        continue;
      if (x + width / 2 > canvas.clientWidth - 52 && y < 90) continue;
      if (x + width / 2 > canvas.clientWidth - 110 && y > canvas.clientHeight - 54) continue;
      if (points.some((p) => Math.abs(x - p.x) < (width + p.width) / 2 + 20 && Math.abs(y - p.y) < 45)) continue;
      points.push({ x, y, width });
      const element = document.createElement('span');
      element.className = 'viirs-location';
      element.textContent = t(ja, en);
      element.setAttribute('aria-hidden', 'true');
      markers.push(new Marker({ element, anchor: 'top', offset: [0, -3] }).setLngLat([lon, lat]).addTo(view));
    }
  }
  draw();
  view.on('moveend', draw);
}

function warn(message) {
  warningMessage = message;
  updateWarning();
}

function updateWarning() {
  // MapLibre can reuse a cached gray tile when the user returns to the same view.
  const visibleFailure =
    failedTiles.size &&
    map
      .coveringTiles({ ...tileGrid, roundZoom: true })
      .some(({ canonical: { z, x, y } }) => failedTiles.has(`${current.date}/${z}/${x}/${y}.png`));
  const missing = visibleFailure
    ? t(
        '取得できなかった地図タイルを灰色の欠測として表示しています。',
        'Map tiles that could not be loaded are shown in gray as missing data.',
      )
    : '';
  const text = [missing, warningMessage].filter(Boolean).join(' ');
  warning.hidden = !text;
  if (warning.textContent !== text) warning.textContent = text;
}

function describe(point) {
  if (!point)
    return t(
      '地図上の地点を選ぶと、積雪の有無と観測日を確認できます。',
      'Select a point to check snow cover and observation date.',
    );
  const { code, snow, latitude, longitude, ndsi, observedDate, cloudPersistenceDays: days } = point;
  const coordinates =
    (point.label ? point.label + ' · ' : '') + latitude.toFixed(5) + '°N, ' + longitude.toFixed(5) + '°E';
  if (snow === null) {
    const reason = code === 239 ? t('海', 'Ocean') : code === 237 ? t('湖', 'Lake') : t('欠測', 'No data');
    return [coordinates, reason, t('積雪判定なし', 'No snow determination')].join(' · ');
  }
  const when = observedDate
    ? t('観測日 ', 'Observed ') + observedDate + ' UTC'
    : t('観測日不明', 'Observation date unknown');
  const age =
    days === null
      ? ''
      : days === 0
        ? t('（対象日）', ' (same day)')
        : t(`（対象日の${days}日前）`, ` (${days}d earlier)`);
  return [coordinates, snow ? t('積雪あり', 'Snow') : t('積雪なし', 'No snow'), 'NDSI ' + ndsi, when + age].join(' · ');
}

function validSelection(data) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(data?.date) &&
    Array.isArray(data.dates) &&
    data.dates.includes(data.date) &&
    URL.canParse(data.url) &&
    new URL(data.url).origin === origin &&
    (!data.point || (Number.isFinite(data.point.latitude) && Number.isFinite(data.point.longitude)))
  );
}

function render(data, initial = false) {
  const { date, point } = data;
  const url = new URL(data.url);
  if (initial || current.date !== date) failedTiles.clear();
  warn('');
  if (app) {
    const link = document.querySelector('footer a');
    link.textContent = t('Powdercrawl で開く', 'Open on Powdercrawl');
    link.href = url.href;
    document.querySelector('footer output').textContent = '';
  }
  if (initial) {
    root.hidden = false;
    root.querySelector('label span').textContent = t('対象日 (UTC)', 'Date (UTC)');
    reset.textContent = t('全国表示', 'Show Japan');
    root.querySelector('.viirs-today').textContent = t('積雪（当日観測）', 'Snow · same day');
    root.querySelector('.viirs-earlier').textContent = t('積雪（過去・観測日不明）', 'Snow · earlier or undated');
    root.querySelector('.viirs-clear').textContent = t('積雪なし', 'No snow');
    root.querySelector('.viirs-water').textContent = t('海・湖', 'Water');
    root.querySelector('.viirs-missing').textContent = t('欠測', 'No data');
    root.querySelector('.viirs-credit a').title = data.source;
    map = new LibreMap({
      container: canvas,
      style: style(date),
      ...(point ? { center: [point.longitude, point.latitude], zoom: pointZoom } : { bounds: skiRegionBounds }),
      renderWorldCopies: false,
      dragRotate: false,
      maxPitch: 0,
      minZoom: tileGrid.minzoom,
      maxZoom: 13,
      attributionControl: false,
      locale: {
        'Map.Title': t('衛星積雪域マップ', 'Satellite snow cover'),
        'NavigationControl.ZoomIn': t('拡大', 'Zoom in'),
        'NavigationControl.ZoomOut': t('縮小', 'Zoom out'),
      },
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new NavigationControl({ showCompass: false }));
    map.addControl(new ScaleControl(), 'bottom-right');
    const loading = document.createElement('div');
    loading.className = 'viirs-loading';
    loading.setAttribute('role', 'status');
    loading.textContent = t('読み込み中…', 'Loading…');
    map.getCanvasContainer().append(loading);
    map.on('dataloading', () => canvas.setAttribute('aria-busy', 'true'));
    map.on('moveend', updateWarning);
    map.on('idle', () => {
      canvas.setAttribute('aria-busy', 'false');
      canvas.removeAttribute('data-switching');
      updateWarning();
    });
    function inspect({ lat, lng }) {
      if (lng < japanBounds[0] || lat < japanBounds[1] || lng > japanBounds[2] || lat > japanBounds[3]) {
        warn(t('日本域の範囲内を選んでください。', 'Select a point within the Japan coverage area.'));
        return;
      }
      void load(select.value, { latitude: lat, longitude: lng });
    }
    map.on('click', ({ lngLat }) => inspect(lngLat));
    map.getCanvas().addEventListener('keydown', (event) => {
      if (event.key === 'Enter') inspect(map.getCenter());
    });
    map.on('error', ({ sourceId }) => {
      if (sourceId === 'cover') warn(t('一部の地図を読み込めませんでした。', 'Some map tiles could not be loaded.'));
    });
    void labels(map).catch(() => warn(t('地名を読み込めませんでした。', 'Place labels could not be loaded.')));
    const marker = document.createElement('div');
    marker.className = 'viirs-pin';
    pin = new Marker({ element: marker });
    for (const fallback of document.querySelectorAll('.viirs-fallback')) fallback.hidden = true;
  } else if (current.date !== date) {
    // Never mix cached tiles from different product dates.
    canvas.setAttribute('data-switching', '');
    map.setStyle(style(date), { diff: false });
  }
  current = data;
  selectedPoint = point;
  select.replaceChildren(...data.dates.map((day) => new Option(day, day, false, date === day)));
  if (point) pin.setLngLat([point.longitude, point.latitude]).addTo(map);
  else pin.remove();
  result.textContent = describe(point);
  result.hidden = !app && !point;
  root.querySelector('.viirs-credit span').textContent =
    t(' · 取得日 ', ' · Accessed ') + data.retrievedAt.slice(0, 10) + t(' UTC · 観測所は気象庁', ' UTC · JMA stations');
  if (!app && !initial) {
    history.replaceState(null, '', url);
    for (const link of document.querySelectorAll('.site-language, .data-format a, link[type="text/markdown"]')) {
      const target = new URL(link.href);
      target.search = url.search;
      link.href = target.href;
    }
  }
}

async function query(date, point, signal) {
  const params = new URLSearchParams();
  if (date) params.set('date', date);
  params.set('lang', root.lang);
  if (point) {
    params.set('latitude', point.latitude);
    params.set('longitude', point.longitude);
  }
  const response = await fetch(api + '?' + params, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok) throw new Error('Data unavailable');
  const data = await response.json();
  if (!validSelection(data) || (date && data.date !== date)) throw new Error('Invalid map selection');
  return data;
}

async function load(date, point) {
  pending?.abort();
  // A date change can arrive before the requested point has finished loading.
  selectedPoint = point;
  const controller = new AbortController();
  pending = controller;
  if (current.date !== date) {
    root.setAttribute('aria-busy', 'true');
    result.hidden = true;
  } else {
    root.removeAttribute('aria-busy');
    result.hidden = false;
    result.textContent = t('読み込み中…', 'Loading…');
  }
  try {
    const data = await query(date, point, controller.signal);
    if (controller.signal.aborted) return;
    if (point?.label) data.point.label = point.label;
    render(data);
  } catch {
    if (controller.signal.aborted) return;
    selectedPoint = current.point;
    select.value = current.date;
    result.textContent = describe(current.point);
    result.hidden = !app && !current.point;
    warn(t('データを取得できませんでした。もう一度お試しください。', 'Data unavailable. Please try again.'));
  } finally {
    if (pending === controller) root.removeAttribute('aria-busy');
  }
}

function offer(message, label, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', action);
  unavailable.replaceChildren(message, button);
}

async function mount(data, showLatest = false) {
  pending?.abort();
  map?.remove();
  map = undefined;
  current = undefined;
  root.hidden = true;
  root.removeAttribute('aria-busy');
  canvas.removeAttribute('data-switching');
  unavailable.hidden = true;
  root.lang = data?.lang === 'en' ? 'en' : 'ja';
  resetSearch();
  if (!data) return;
  document.documentElement.lang = root.lang;
  if (app) {
    document.querySelector('footer output').textContent = '';
    document.querySelector('footer a').href = origin + t('/snow-cover', '/en/snow-cover');
  }
  if (!validSelection(data)) {
    unavailable.hidden = false;
    unavailable.textContent = t('衛星積雪域データを取得できませんでした。', 'Satellite snow cover is unavailable.');
    return;
  }
  if (app) {
    // Hosts can replay old tool results. Check today's publication list before requesting any tiles.
    const controller = new AbortController();
    pending = controller;
    unavailable.hidden = false;
    unavailable.textContent = t('公開中の対象日を確認中…', 'Checking available dates…');
    const link = new URL(data.url);
    link.searchParams.delete('date');
    document.querySelector('footer a').href = link.href;
    try {
      const latest = await query(null, showLatest ? data.point : undefined, controller.signal);
      if (controller.signal.aborted) return;
      if (!showLatest && !latest.dates.includes(data.date)) {
        offer(
          t(`${data.date}（UTC）の公開は終了しました。`, `The map for ${data.date} (UTC) is no longer available.`),
          t('最新日を表示', 'Show latest date'),
          () => void mount(data, true),
        );
        return;
      }
      data = showLatest ? latest : { ...data, dates: latest.dates };
    } catch {
      if (!controller.signal.aborted)
        offer(
          t('公開中の対象日を確認できませんでした。', 'Could not check available dates.'),
          t('再試行', 'Retry'),
          () => void mount(data, showLatest),
        );
      return;
    }
    unavailable.hidden = true;
  }
  try {
    render(data, true);
  } catch {
    root.hidden = true;
    unavailable.hidden = false;
    unavailable.textContent = t(
      '地図を表示できません。地図には WebGL 2 対応のブラウザが必要です。',
      'The map could not load. Use a browser with WebGL 2 enabled.',
    );
    if (app)
      unavailable.textContent +=
        ' ' + data.date + ' UTC · NASA VIIRS VJ110A1F V2' + (data.point ? ' · ' + describe(data.point) : '');
  }
}

select.addEventListener('change', () => void load(select.value, selectedPoint));
reset.addEventListener('click', () => map.fitBounds(japanBounds, { padding: 12, animate: false }));

function connectApp() {
  const protocolVersion = '2026-01-26';
  let target = '*';
  let capabilities;
  let id = 1;
  const send = (message) => parent.postMessage({ jsonrpc: '2.0', ...message }, target);
  const resize = new ResizeObserver(() =>
    send({
      method: 'ui/notifications/size-changed',
      params: { width: document.body.offsetWidth, height: document.body.offsetHeight },
    }),
  );
  function receive({ source, origin, data }) {
    if (source !== parent || (target !== '*' && target !== origin) || data?.jsonrpc !== '2.0') return;
    if (!capabilities) {
      if (
        data.id !== 1 ||
        data.method ||
        data.result?.protocolVersion !== protocolVersion ||
        !data.result.hostCapabilities
      )
        return;
      capabilities = data.result.hostCapabilities;
      if (origin && origin !== 'null') target = origin;
      send({ method: 'ui/notifications/initialized' });
      resize.observe(document.body);
    } else if (data.method === 'ui/notifications/tool-result') {
      void mount(data.params?.isError ? {} : (data.params?.structuredContent ?? {}));
    } else if (data.method === 'ui/notifications/tool-cancelled' || data.method === 'ui/resource-teardown') {
      void mount();
      if (data.method === 'ui/resource-teardown') {
        removeEventListener('message', receive);
        resize.disconnect();
        send({ id: data.id, result: {} });
      }
    } else if (data.method === 'ping') send({ id: data.id, result: {} });
    else if (!data.method && data.id === id && data.result && !data.result.isError) {
      document.querySelector('footer output').textContent = '';
    }
  }
  addEventListener('message', receive);
  document.addEventListener('click', (event) => {
    const link = event.target.closest('a');
    if (!link) return;
    document.querySelector('footer output').textContent = link.href;
    if (capabilities?.openLinks) {
      event.preventDefault();
      send({ id: ++id, method: 'ui/open-link', params: { url: link.href } });
    }
  });
  send({
    id,
    method: 'ui/initialize',
    params: {
      protocolVersion,
      appInfo: { name: 'Powdercrawl', version: '1.0.0' },
      appCapabilities: {},
    },
  });
}

if (app) connectApp();
else void mount(JSON.parse(document.querySelector('#viirs-initial').textContent));
