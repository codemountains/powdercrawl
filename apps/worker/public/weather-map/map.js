import { Map as LibreMap, Marker, NavigationControl } from '../viirs/maplibre/maplibre-gl.mjs';
import { loadSnow, paintSnow } from './analysis.js';
import { connectApp } from './app.js';
import {
  analysisScale,
  bounds,
  decode,
  forecastScale,
  paintAmounts,
  paintIsotherms,
  paintNames,
  placeLabels,
  prepare,
  viewport,
  windField,
} from './fields.js';

const root = document.querySelector('.weather-map');
const app = root.hasAttribute('data-app');
const origin = new URL(import.meta.url).origin;
const api = origin + '/api/weather-map';
const status = document.querySelector('.weather-status');
const find = (name) => root.querySelector('.weather-' + name);
const control = (name) => root.querySelector('[name=' + name + ']');
const play = find('play');
const model = control('model');
const layer = control('layer');
const temperature = control('temperature');
const wind = control('wind');
const relief = control('relief');
const speed = control('speed');
const seek = control('time');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const t = (ja, en) => (root.lang === 'en' ? en : ja);
const label = (element, value) => element.setAttribute('aria-label', value);
const hour = 3600000;
const latest = 24;
const last = 72;
const models = { icon: 'ICON', ifs: 'ECMWF IFS', gfs: 'GFS', msm: 'MSM' };

function jst(utc, full = false) {
  const local = new Date(Date.parse(utc) + 9 * hour).toISOString();
  return local
    .slice(full ? 0 : 5, 16)
    .replace('T', ' ')
    .replaceAll('-', '/');
}

function translate() {
  const labels = {
    model: t('予報モデル', 'Model'),
    layer: t('予報の種類', 'Forecast'),
    snow: t('降雪水量', 'Snow (water)'),
    rain: t('降水量', 'Precipitation'),
    temperature: t('上空の気温', 'Temperature'),
    off: t('非表示', 'Off'),
    wind: t('風', 'Wind'),
    relief: t('陰影', 'Relief'),
    latest: t('最新', 'Latest'),
    loading: t('読み込み中…', 'Loading…'),
    jma: t('気象庁（解析降雪量・地名）', 'JMA snow analysis and place names'),
    gsi: t('地理院タイル（陰影起伏図）', 'GSI hillshade'),
    edits: t('Powdercrawl が加工・重ね合わせ', 'Processed and overlaid by Powdercrawl'),
  };
  for (const el of root.querySelectorAll('[data-label]')) el.textContent = labels[el.dataset.label];
  label(seek, t('表示時刻（日本時間）', 'Valid time (JST)'));
  label(speed, t('再生速度', 'Playback speed'));
}

function legend(past) {
  const { colors, breaks } = past ? analysisScale : forecastScale;
  const key = find('legend');
  key.replaceChildren();
  for (const [i, color] of colors.entries()) {
    const swatch = document.createElement('span');
    swatch.style.setProperty('--band', color);
    swatch.textContent = i ? String(breaks[i - 1]) : '<' + breaks[0];
    key.append(swatch);
  }
  const missing = document.createElement('span');
  missing.style.setProperty('--band', '#76767d');
  missing.textContent = t('欠測', 'N/A');
  key.append(missing);
}

function createMap(selection) {
  const point = Number.isFinite(selection.latitude) && Number.isFinite(selection.longitude);
  const center = [selection.longitude, selection.latitude];
  const map = new LibreMap({
    container: find('base'),
    ...(point ? { center, zoom: 7 } : { bounds: [134.6, 34.8, 146.2, 45.8], fitBoundsOptions: { padding: 32 } }),
    minZoom: 2,
    maxZoom: 11,
    maxPitch: 0,
    dragRotate: false,
    renderWorldCopies: false,
    attributionControl: false,
    locale: {
      'Map.Title': t('降雪・降水と風の地図', 'Snow, precipitation and wind'),
      'NavigationControl.ZoomIn': t('拡大', 'Zoom in'),
      'NavigationControl.ZoomOut': t('縮小', 'Zoom out'),
    },
    style: {
      version: 8,
      sources: {
        relief: {
          type: 'raster',
          tileSize: 256,
          bounds,
          minzoom: 2,
          maxzoom: 12,
          tiles: ['https://cyberjapandata.gsi.go.jp/xyz/hillshademap/{z}/{x}/{y}.png'],
        },
      },
      layers: [
        { id: 'ocean', type: 'background', paint: { 'background-color': '#09283e' } },
        {
          id: 'land',
          type: 'raster',
          source: 'relief',
          paint: {
            'raster-opacity': 0.65,
            'raster-brightness-min': 0.17,
            'raster-brightness-max': 0.86,
            'raster-fade-duration': 0,
          },
        },
      ],
    },
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new NavigationControl({ showCompass: false }));
  if (point) {
    const pin = document.createElement('div');
    pin.className = 'weather-pin';
    new Marker({ element: pin }).setLngLat(center).addTo(map);
  }
  return map;
}

function message(text, button, action, container = status) {
  container.replaceChildren(text);
  container.hidden = !text;
  if (!action) return;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = button;
  retry.onclick = action;
  container.append(retry);
}

let session;
async function show(selection, followLatest = !app && !new URL(location.href).searchParams.has('time')) {
  session?.abort();
  root.hidden = true;
  message('');
  if (app) document.querySelector('footer a').href = origin + '/forecast/map';
  if (!selection) return;
  root.lang = selection.lang === 'en' ? 'en' : 'ja';
  if (app) document.documentElement.lang = root.lang;
  if (
    !Object.hasOwn(models, selection.model) ||
    !['snow', 'precipitation'].includes(selection.layer) ||
    typeof selection.wind !== 'boolean' ||
    ![null, 850, 700].includes(selection.temperature) ||
    !Number.isFinite(Date.parse(selection.time)) ||
    !URL.canParse(selection.url) ||
    new URL(selection.url).origin !== origin
  ) {
    message(t('地図の表示条件を確認できません。', 'Invalid map selection.'));
    return;
  }
  session = new AbortController();
  const { signal } = session;
  message(t('公開中の時刻を確認中…', 'Checking available times…'));
  let index;
  try {
    const response = await fetch(api, { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
    if (!response.ok) throw Error('No index');
    index = await response.json();
    if (
      !Array.isArray(index.analysis) ||
      !Array.isArray(index.frames) ||
      !(index.analysis.length || index.frames.length)
    )
      throw Error('No data');
  } catch {
    if (!signal.aborted)
      message(
        t('地図データを取得できません。', 'Map data unavailable.'),
        t('再試行', 'Retry'),
        () => void show(selection, followLatest),
      );
    return;
  }
  if (signal.aborted) return;
  const boundary = index.analysis.length ? Date.parse(index.analysis.at(-1)) : Math.floor(Date.now() / hour) * hour;
  const slot = (Date.parse(selection.time) - boundary) / hour + latest;
  if (!followLatest && (!Number.isInteger(slot) || slot < 0 || slot > last)) {
    message(
      t('この時刻は公開範囲外です。', 'This time is no longer available.'),
      t('最新を表示', 'Show latest'),
      () => void show(selection, true),
    );
    return;
  }
  translate();
  message('');
  model.value = selection.model;
  layer.value = selection.layer;
  temperature.value = String(selection.temperature ?? '');
  wind.checked = selection.wind;
  relief.checked = true;
  speed.value = '1';
  seek.value = String(followLatest ? latest : slot);
  root.hidden = false;
  let map;
  try {
    map = createMap(selection);
  } catch {
    root.hidden = true;
    message(t('地図には WebGL 2 対応のブラウザが必要です。', 'Use a browser with WebGL 2 enabled to view the map.'));
    return;
  }
  mount(map, index, boundary, selection, signal, followLatest);
}

function mount(map, index, boundary, selection, signal, followLatest) {
  const at = (slot) => new Date(boundary + (slot - latest) * hour).toISOString().replace('.000Z', 'Z');
  const ticks = [0, latest, last];
  find('ticks').replaceChildren(
    ...ticks.map((slot) => {
      const el = document.createElement('span');
      el.textContent = slot === latest ? t('解析 / 予報', 'Analysis / Forecast') : jst(at(slot)).slice(0, -3);
      return el;
    }),
  );
  const isVisible = () => !document.hidden && inView && !signal.aborted;
  let inView = true,
    playing = false,
    ready = false;
  let timer, animation, request, current, prefetch;
  // MSM's precipitation fallback should not overwrite a rider's layer choice.
  let preferredLayer = selection.layer;
  let names = [],
    alerts = [],
    retryable = false,
    terrainError = false;
  const files = new Map();
  const particles = [];
  function warn() {
    const messages = [...alerts];
    if (terrainError && relief.checked) messages.push(t('背景の地形を取得できません。', 'Terrain unavailable.'));
    message(messages.join(' '), t('再試行', 'Retry'), retryable ? select : undefined, find('warning'));
  }

  // Keep only a handful of frames in memory. Do not keep a failed or
  // cancelled download; returning to that hour should retry it.
  async function fetchFile(path, parse, cancel, settled) {
    if (files.has(path)) return files.get(path);
    try {
      await settled;
      if (cancel.aborted) return;
      const response = await fetch(api + '/' + path, { signal: AbortSignal.any([cancel, AbortSignal.timeout(10000)]) });
      if (!response.ok) return;
      const data = await parse(response);
      if (cancel.aborted) return;
      files.set(path, data);
      if (files.size > 16) files.delete(files.keys().next().value);
      return data;
    } catch {
      return;
    }
  }

  // Keep one initialization per forecast model for the entire playback.
  // A time missing from that run must not fall back to a previous run.
  const runs = new Map();
  for (const frame of index.frames) {
    if (frame.time <= at(latest) || frame.time > at(last) || frame.grid !== 'surface' || frame.run >= frame.time)
      continue;
    if (!runs.has(frame.model) || runs.get(frame.model) < frame.run) runs.set(frame.model, frame.run);
  }
  function frames(slot) {
    const time = at(slot);
    const past = slot <= latest;
    const name = past ? 'msm' : model.value;
    const run = past ? time : runs.get(name);
    const candidates = index.frames.filter((f) => f.model === name && f.time === time && f.run === run);
    const surface = candidates.find((f) => f.grid === 'surface');
    const upper = candidates.find((f) => f.grid === 'upper');
    return { time, past, surface, upper, snow: past && index.analysis.includes(time) };
  }
  function download(slot, cancel, settled) {
    const { time, past, surface, upper, snow } = frames(slot);
    const get = (path, parse) => fetchFile(path, parse, cancel, settled);
    const read = (frame) => frame && get(frame.path, async (response) => decode(frame, await response.arrayBuffer()));
    return Promise.all([
      snow ? loadSnow(viewport(map), time, get) : undefined,
      !past || wind.checked ? read(surface) : undefined,
      temperature.value ? read(upper) : undefined,
    ]);
  }

  function paint() {
    cancelAnimationFrame(animation);
    const view = viewport(map);
    const field = prepare(find('field'), view);
    const flow = prepare(find('wind'), view);
    if (current?.snow) paintSnow(field, view, current.snow);
    if (current?.amount) paintAmounts(field, view, current.surface, current.amount);
    const free = placeLabels(view, find('caption'), find('legend'));
    if (current?.isotherm) paintIsotherms(field, view, current.upper, current.isotherm, free);
    paintNames(field, view, names, root.lang === 'en', free);
    if (!current?.wind || !isVisible()) return;
    const draw = windField(flow, view, current.surface, !reduced.matches && !map.isMoving(), particles);
    if (!draw) return;
    function tick(now) {
      draw(now);
      animation = requestAnimationFrame(tick);
    }
    // Warm the short trails with this frame’s vectors only.
    const start = performance.now();
    for (let step = 5; step >= 0; step--) draw(start - step * 41);
    animation = requestAnimationFrame(tick);
  }

  function replaceUrl(url, cancel, retry = true) {
    if (cancel.aborted || location.href === url.href) return;
    try {
      history.replaceState(null, '', url);
    } catch (error) {
      if (error.name !== 'SecurityError') throw error;
      // WebKit temporarily limits history updates. Render now, then retry
      // once after the limit window only if this is still the selected frame.
      if (retry) setTimeout(() => replaceUrl(url, cancel, false), 10000);
    }
  }

  function updateLinks(time, cancel) {
    const url = new URL(selection.url);
    // A bookmarked latest view should still follow new analyses. MCP citations
    // and explicit time links always identify the hour that was requested.
    if (!app && followLatest) url.searchParams.delete('time');
    else url.searchParams.set('time', time);
    url.searchParams.set('model', model.value);
    url.searchParams.set('layer', layer.value);
    url.searchParams.set('wind', String(wind.checked));
    if (temperature.value) url.searchParams.set('temperature', temperature.value);
    else url.searchParams.delete('temperature');
    if (app) {
      const link = document.querySelector('footer a');
      link.href = url.href;
      link.textContent = t('Powdercrawl で開く', 'Open on Powdercrawl');
    } else {
      replaceUrl(url, cancel);
      for (const link of document.querySelectorAll('.site-language, .data-format a, link[type="text/markdown"]')) {
        const target = new URL(link.href);
        target.search = url.search;
        link.href = target.href;
      }
    }
  }

  async function load(prepared, scrubbing = false) {
    if (signal.aborted) return;
    clearTimeout(timer);
    prefetch?.abort();
    request?.abort();
    request = new AbortController();
    const cancel = request.signal;
    const slot = seek.valueAsNumber;
    const { past, time, surface, upper, snow } = frames(slot);
    const msm = model.value === 'msm';
    layer.querySelector('[value=snow]').disabled = msm;
    layer.value = msm ? 'precipitation' : preferredLayer;
    const amount = layer.value;
    const isotherm = temperature.value ? 't' + temperature.value : '';
    const mode = past ? t('気象庁 解析', 'JMA analysis') : models[model.value] + t(' 予報', ' forecast');
    const caption = find('caption');
    find('mode').textContent = mode;
    caption.dataset.phase = past ? 'analysis' : 'forecast';
    caption.querySelector('time').textContent = jst(time) + ' JST';
    caption.querySelector('time').dateTime = time;
    seek.setAttribute('aria-valuetext', mode + ' ' + jst(time, true) + ' JST');
    const metric = amount === 'snow' ? t('降雪水量', 'Snow water equivalent') : t('降水量', 'Precipitation');
    find('metric').textContent = past
      ? t('3時間降雪量（cm）', '3 h snowfall (cm)')
      : surface?.step
        ? t(surface.step + '時間' + metric + '（mm）', metric + ' (' + surface.step + ' h, mm)')
        : metric + ' (mm)';
    legend(past);
    root.setAttribute('aria-busy', 'true');
    ready = false;
    if (!prepared) {
      find('loading').hidden = false;
      if (current) {
        current = undefined;
        paint();
      }
    }
    // A drag can cross dozens of hours. The caption and the hours in memory
    // follow it, but wait for it to settle before requesting a screenful of
    // tiles or updating the browser history.
    const settled = scrubbing ? new Promise((done) => setTimeout(done, 150)) : undefined;
    const [analysis, lower, aloft] = prepared ?? (await download(slot, cancel, settled));
    if (cancel.aborted) return;
    alerts = [];
    const hasWind = wind.checked && lower?.u && lower?.v;
    const hasTemperature = isotherm && aloft?.[isotherm];
    const showAmount = !past && surface?.step && lower?.[amount];
    const failedSurface = surface && (!past || wind.checked) && !lower;
    const failedUpper = upper && isotherm && !aloft;
    const failedAnalysis = analysis && (!analysis.mask || analysis.tiles.some((tile) => tile.bitmap === undefined));
    retryable = Boolean(failedSurface || failedUpper || failedAnalysis);
    if (retryable) playing = false;
    if (!index.analysis.length)
      alerts.push(t('気象庁の解析降雪量を取得できません。', 'JMA snowfall analyses are unavailable.'));
    if (!runs.has(model.value)) alerts.push(t('選択したモデルの予報はありません。', 'No forecasts for this model.'));
    if (past && index.analysis.length && !snow)
      alerts.push(t('この時刻の解析降雪量はありません。', 'No snow analysis for this hour.'));
    if (failedAnalysis)
      alerts.push(
        t('解析画像または欠測範囲を一部取得できません。', 'Some snow tiles or the no-data mask are unavailable.'),
      );
    if (failedSurface)
      alerts.push(
        past
          ? t('風のデータを読み込めませんでした。', 'Could not load wind data.')
          : t('予報データを読み込めませんでした。', 'Could not load forecast data.'),
      );
    if (failedUpper) alerts.push(t('上空の気温を読み込めませんでした。', 'Could not load temperatures aloft.'));
    if (msm)
      alerts.push(
        t(
          'MSM の予報は降雪水量を提供していないため、降水量を表示します。',
          'MSM provides total precipitation without a separate snowfall field.',
        ),
      );
    if (!past && runs.has(model.value) && !failedSurface && !showAmount)
      alerts.push(t('この時刻の予報値はありません。', 'No forecast amount for this hour.'));
    if (past && (wind.checked || isotherm) && !surface && !upper) {
      alerts.push(
        t(
          '過去の風と上空の気温は、MSM 初期値のある時刻に表示します。',
          'Past wind and temperatures appear only at available MSM initialization times.',
        ),
      );
    } else {
      if (wind.checked && !failedSurface && !hasWind) alerts.push(t('風のデータなし。', 'Wind unavailable.'));
      if (isotherm && !failedUpper && !hasTemperature)
        alerts.push(t('上空の気温データなし。', 'Temperature unavailable.'));
    }
    const info = [];
    const run = surface?.run ?? upper?.run;
    if (run && (!past || hasWind || hasTemperature))
      info.push((past ? t('MSM 初期値 ', 'MSM initial state ') : t('初期時刻 ', 'Run ')) + jst(run, true) + ' JST');
    if (hasWind)
      info.push(
        reduced.matches
          ? t('地上10 mの風（長い矢印ほど強い）', '10 m wind (longer arrows mean stronger wind)')
          : t('地上10 mの風（流れが速いほど強い）', '10 m wind (faster trails mean stronger wind)'),
      );
    if (hasTemperature) info.push(temperature.value + t(' hPa 等温線（6°C間隔）', ' hPa isotherms (6°C interval)'));
    const stamp = (title, time) => info.push(title + ' ' + jst(time, true) + ' JST');
    const ground = lower && surface?.retrievedAt;
    const upperAir = hasTemperature && upper?.retrievedAt;
    if (past && index.analysisRetrievedAt)
      stamp(t('解析一覧取得', 'Analysis index retrieved'), index.analysisRetrievedAt);
    if (ground && upperAir && ground !== upperAir) {
      stamp(t('地上格子取得', 'Surface grid retrieved'), ground);
      stamp(t('上空格子取得', 'Upper grid retrieved'), upperAir);
    } else if (ground || upperAir) stamp(t('格子取得', 'Grids retrieved'), ground || upperAir);
    if (
      (past && !index.analysisRetrievedAt) ||
      (lower && !ground) ||
      (hasTemperature && !upperAir) ||
      (!past && !ground && !upperAir)
    )
      stamp(t('一覧確認', 'Index checked'), index.retrievedAt);
    find('info').replaceChildren(
      ...info.map((text) => {
        const item = document.createElement('span');
        item.textContent = text;
        return item;
      }),
    );
    current = {
      snow: analysis,
      surface: lower,
      upper: aloft,
      amount: showAmount ? amount : null,
      wind: Boolean(hasWind),
      isotherm: hasTemperature ? isotherm : null,
    };
    warn();
    paint();
    find('loading').hidden = true;
    ready = true;
    root.setAttribute('aria-busy', 'false');
    schedule();
    await settled;
    if (!cancel.aborted) updateLinks(time, cancel);
  }

  function next(slot) {
    for (let i = slot + 1; i <= last; i++) {
      const frame = frames(i);
      if (frame.past ? frame.snow : frame.surface?.step) return i;
    }
  }
  function schedule() {
    clearTimeout(timer);
    prefetch?.abort();
    play.setAttribute('aria-pressed', String(playing));
    label(play, playing ? t('一時停止', 'Pause') : t('再生', 'Play'));
    if (!playing || !isVisible() || !ready) return;
    const slot = next(seek.valueAsNumber);
    if (slot === undefined) {
      playing = false;
      schedule();
      return;
    }
    // Fetch just the next visible hour. The timestamp, slider and raster
    // advance together after both the playback delay and downloads finish.
    prefetch = new AbortController();
    const cancel = prefetch.signal;
    const pending = download(slot, cancel);
    timer = setTimeout(() => {
      void pending.then((prepared) => {
        if (cancel.aborted) return;
        seek.valueAsNumber = slot;
        followLatest = slot === latest;
        void load(prepared);
      });
    }, 950 / Number(speed.value));
  }
  function select(event) {
    playing = false;
    schedule();
    const scrubbing = event?.target === seek;
    if (scrubbing) followLatest = seek.valueAsNumber === latest;
    void load(undefined, scrubbing);
  }
  play.onclick = () => {
    playing = !playing;
    if (playing && next(seek.valueAsNumber) === undefined) {
      seek.valueAsNumber = next(-1) ?? latest;
      followLatest = seek.valueAsNumber === latest;
      void load();
    }
    schedule();
  };
  seek.oninput = select;
  speed.onchange = schedule;
  find('latest').onclick = () => {
    followLatest = true;
    seek.valueAsNumber = index.analysis.length ? latest : (next(latest) ?? latest);
    select();
  };
  for (const input of [model, temperature, wind]) input.onchange = select;
  layer.onchange = () => {
    if (model.value !== 'msm') preferredLayer = layer.value;
    select();
  };
  function toggleRelief() {
    if (map.getStyle() && map.getLayer('land'))
      map.setLayoutProperty('land', 'visibility', relief.checked ? 'visible' : 'none');
    if (relief.checked) terrainError = false;
    warn();
  }
  relief.onchange = toggleRelief;
  map.once('load', () => {
    if (!relief.checked) toggleRelief();
  });
  function visibility() {
    schedule();
    paint();
  }
  const observer = new IntersectionObserver(([entry]) => {
    if (signal.aborted || inView === entry.isIntersecting) return;
    inView = entry.isIntersecting;
    visibility();
  });
  observer.observe(find('viewport'));
  document.addEventListener('visibilitychange', visibility, { signal });
  reduced.addEventListener('change', paint, { signal });
  map.on('move', paint);
  map.on('moveend', () => {
    if (seek.valueAsNumber <= latest) void load();
    else paint();
  });
  map.on('error', ({ sourceId }) => {
    if (sourceId !== 'relief') return;
    terrainError = true;
    warn();
  });
  signal.addEventListener('abort', () => {
    request?.abort();
    prefetch?.abort();
    clearTimeout(timer);
    cancelAnimationFrame(animation);
    observer.disconnect();
    map.remove();
    files.clear();
  });
  if (followLatest && !index.analysis.length) seek.valueAsNumber = next(latest) ?? latest;
  schedule();
  // Another MCP result reuses the canvases. Clear the previous place first.
  paint();
  void load();
  void fetch(origin + '/viirs/stations.json', { signal })
    .then((response) => response.json())
    .then((stations) => {
      if (signal.aborted) return;
      const key = [
        '札幌',
        '東京',
        '長野',
        '新潟',
        '仙台',
        '青森',
        '秋田',
        '旭川',
        '函館',
        '釧路',
        '金沢',
        '名古屋',
        '大阪',
        '広島',
        '福岡',
        '那覇',
        '白馬',
        '野沢温泉',
        '倶知安',
        '湯沢',
      ];
      const rank = ([name]) => (key.includes(name) ? key.indexOf(name) : key.length);
      names = stations.sort((a, b) => rank(a) - rank(b));
      paint();
    })
    .catch(() => {});
}

if (app) connectApp(show);
else void show(JSON.parse(document.querySelector('#weather-map-initial').textContent));
