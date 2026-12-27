// Match the spellings in the place index, including full-width input, kana and macrons.
function normalize(text) {
  return text
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) - 0x60))
    .replace(/[\s・_-]/g, '');
}

function matches(places, query) {
  const hits = [];
  const counts = new Map();
  for (const place of places) {
    const [keys, , type] = place;
    if (!keys.includes(query)) continue;
    const names = keys.split('\t');
    const rank = names[0] === query ? 0 : names.includes(query) ? 1 : keys.startsWith(query) ? 2 : 3;
    // Interleave kinds within a rank so mountain names cannot crowd out matching ski resorts.
    const kind =
      type === 'station' ? 'station' : type === 'summit' || type === 'representative' ? 'mountain' : 'resort';
    const key = rank + kind;
    const index = counts.get(key) ?? 0;
    counts.set(key, index + 1);
    if (rank <= 1 || index < 20) hits.push({ place, rank, index });
  }
  // Never truncate exact matches. Even peaks in one prefecture can share a name and elevation.
  const shown = hits.sort((a, b) => a.rank - b.rank || a.index - b.index).filter(({ rank }, i) => rank <= 1 || i < 20);
  const groups = Map.groupBy(shown, ({ place: [, name, type, , , elevation, area] }) =>
    [name, type, elevation, area].join('\t'),
  );
  for (const group of groups.values()) {
    if (group.length > 1) for (const hit of group) hit.ambiguous = true;
  }
  return shown;
}

async function catalog() {
  const response = await fetch(new URL('./places.json', import.meta.url), { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('Places unavailable');
  return response.json();
}

export function setupSearch(box, t, choose) {
  // A host can still have a cached MCP document from before the search field was added.
  if (!box) return () => {};
  const input = box.querySelector('input');
  const list = box.querySelector('[role="listbox"]');
  const status = box.querySelector('[role="status"]');
  let places, active;
  let revision = 0;
  let composing = false;

  function close() {
    revision++;
    active = null;
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', 'false');
    list.hidden = true;
    list.replaceChildren();
    status.textContent = '';
  }

  function highlight(option) {
    active?.setAttribute('aria-selected', 'false');
    active = option;
    active.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', active.id);
    active.scrollIntoView({ block: 'nearest' });
  }

  function option({ place, ambiguous }, i) {
    const [, ja, type, latitude, longitude, elevation, area, areaEn, en] = place;
    const name = t(ja, en ?? ja);
    const [kind, point] = {
      station: [t('観測所', 'Station')],
      verified: [t('スキー場', 'Ski resort'), t('上部', 'Upper slope')],
      estimated: [t('スキー場', 'Ski resort'), t('上部（推定）', 'Upper slope (estimated)')],
      summit: [t('山', 'Mountain'), t('山頂', 'Summit')],
      representative: [t('山', 'Mountain'), t('代表点（推定）', 'Representative point (estimated)')],
    }[type];
    const item = document.createElement('div');
    item.id = 'viirs-place-' + i;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', 'false');
    const title = document.createElement('strong');
    title.textContent = name;
    const category = document.createElement('span');
    category.textContent = kind;
    const details = document.createElement('small');
    const coordinates = ambiguous ? latitude.toFixed(4) + '°N, ' + longitude.toFixed(4) + '°E' : '';
    details.textContent = [t(area, areaEn), elevation === null ? '' : elevation + ' m', point, coordinates]
      .filter(Boolean)
      .join(' · ');
    item.append(title, category, details);
    item.addEventListener('click', () => {
      input.value = '';
      input.blur();
      choose({ latitude, longitude, label: name + ' · ' + (point || kind) });
    });
    return item;
  }

  async function suggest(key) {
    close();
    const query = normalize(input.value);
    if (!query || composing || document.activeElement !== input) return;
    const request = revision;
    if (!places) status.textContent = t('読み込み中…', 'Loading…');
    try {
      const results = await (places ??= catalog());
      if (request !== revision) return;
      const options = matches(results, query).map(option);
      if (!options.length) {
        status.textContent = t('見つかりません。別の名前で検索してください。', 'No matches. Try another name.');
        return;
      }
      status.textContent = '';
      list.replaceChildren(...options);
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      if (key === 'Enter') list.firstElementChild.click();
      else if (key) highlight(key === 'ArrowUp' ? list.lastElementChild : list.firstElementChild);
    } catch {
      places = undefined;
      if (request === revision)
        status.textContent = t(
          '候補を読み込めません。再度検索してください。',
          'Could not load places. Try searching again.',
        );
    }
  }

  input.addEventListener('input', () => void suggest());
  input.addEventListener('focus', () => void suggest());
  input.addEventListener('blur', close);
  input.addEventListener('compositionstart', () => {
    composing = true;
    close();
  });
  input.addEventListener('compositionend', () => {
    composing = false;
    void suggest();
  });
  list.addEventListener('mousedown', (event) => event.preventDefault());
  input.addEventListener('keydown', (event) => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Enter' && input.value.trim()) {
      event.preventDefault();
      if (list.hidden) void suggest(event.key);
      else (active ?? list.firstElementChild).click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!input.value.trim()) return;
      event.preventDefault();
      if (list.hidden) void suggest(event.key);
      else if (event.key === 'ArrowDown') highlight(active?.nextElementSibling ?? list.firstElementChild);
      else highlight(active?.previousElementSibling ?? list.lastElementChild);
    }
  });

  return () => {
    close();
    composing = false;
    input.value = '';
    input.placeholder = t('観測所・スキー場・山を検索', 'Station, ski resort or mountain');
    input.setAttribute('aria-label', t(input.placeholder, 'Search stations, ski resorts or mountains'));
    list.setAttribute('aria-label', t('地点の候補', 'Places'));
  };
}
