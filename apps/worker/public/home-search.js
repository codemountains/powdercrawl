const input = document.querySelector('#station-query');
const submitButton = input.form.querySelector('[type="submit"]');
const list = document.querySelector('#station-suggestions');
const status = document.querySelector('#station-search-status');
const japanese = document.documentElement.lang === 'ja';
const queryLimit = Number(input.form.dataset.queryLimit);

input.setAttribute('role', 'combobox');
input.setAttribute('aria-autocomplete', 'list');
input.setAttribute('aria-controls', list.id);
input.setAttribute('aria-expanded', 'false');

let revision = 0;
let timer;
let composing = false;
let selected = null;

function closeSuggestions() {
  revision++;
  clearTimeout(timer);
  selected = null;
  input.removeAttribute('aria-activedescendant');
  input.setAttribute('aria-expanded', 'false');
  list.hidden = true;
  list.replaceChildren();
  status.className = 'visually-hidden';
  status.textContent = '';
}

function selectOption(option) {
  selected?.setAttribute('aria-selected', 'false');
  selected = option;
  selected.setAttribute('aria-selected', 'true');
  input.setAttribute('aria-activedescendant', selected.id);
  selected.scrollIntoView({ block: 'nearest' });
}

function stationOption(station, index) {
  const option = document.createElement('a');
  option.href = station.url;
  option.id = 'station-option-' + index;
  option.tabIndex = -1;
  option.setAttribute('role', 'option');
  option.setAttribute('aria-selected', 'false');
  const title = document.createElement('strong');
  title.textContent = station.meta.title;
  const details = document.createElement('span');
  const elevation = japanese ? '標高' + station.meta.elevation + ' m' : 'Elevation ' + station.meta.elevation + ' m';
  details.textContent = [station.meta.location, elevation, station.meta.observations].filter(Boolean).join(' · ');
  option.append(title, details);
  return option;
}

function positionDropdown() {
  const popup = list.hidden ? status : list;
  if (!popup.classList.contains('station-dropdown') || popup.hidden) return;
  const field = input.form.getBoundingClientRect();
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const bottom = top + (viewport?.height ?? window.innerHeight);
  const headerBottom = document.querySelector('.site-header').getBoundingClientRect().bottom;
  const above = field.top - Math.max(top, headerBottom) - 8;
  const below = bottom - field.bottom - 8;
  const openAbove = below < popup.scrollHeight + 2 && above > below;
  popup.toggleAttribute('data-above', openAbove);
  popup.style.setProperty('--dropdown-space', Math.max(0, openAbove ? above : below) + 'px');
}

async function showSuggestions(query, request, openingKey) {
  try {
    const pagefind = await import('/pagefind/pagefind.js');
    if (request !== revision) return;
    const { results } = await pagefind.search(query);
    if (request !== revision) return;
    const stations = await Promise.all(results.slice(0, 5).map((result) => result.data()));
    if (request !== revision) return;
    if (!stations.length) {
      status.className = 'station-dropdown';
      status.textContent = japanese ? '観測所の候補が見つかりません。' : 'No station suggestions found.';
      positionDropdown();
      return;
    }
    list.replaceChildren(...stations.map(stationOption));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    const count = stations.length;
    status.textContent = japanese
      ? `候補を${count}件表示しています。`
      : `${count} station suggestion${count === 1 ? '' : 's'} shown.`;
    positionDropdown();
    if (openingKey) selectOption(openingKey === 'ArrowUp' ? list.lastElementChild : list.firstElementChild);
  } catch {
    if (request !== revision) return;
    status.className = 'station-dropdown';
    status.textContent = japanese
      ? '候補を読み込めません。Enterで観測所を検索できます。'
      : 'Suggestions are unavailable. Press Enter to search stations.';
    positionDropdown();
  }
}

function stationQuery(value) {
  const query = value.normalize('NFKC').trim();
  return query.length <= queryLimit ? query : '';
}

function scheduleSuggestions(openingKey) {
  closeSuggestions();
  const query = stationQuery(input.value);
  if (composing || document.activeElement !== input || !query) return;
  timer = setTimeout(showSuggestions, 100, query, revision, openingKey);
}

function syncSubmitButton() {
  submitButton.disabled = !input.validity.valid;
}

syncSubmitButton();
window.addEventListener('pageshow', syncSubmitButton);
input.addEventListener('focus', () => scheduleSuggestions());
input.addEventListener('input', () => {
  syncSubmitButton();
  scheduleSuggestions();
});
input.addEventListener('blur', closeSuggestions);
input.addEventListener('compositionstart', () => {
  composing = true;
  closeSuggestions();
});
input.addEventListener('compositionend', () => {
  composing = false;
  scheduleSuggestions();
});
input.form.addEventListener('submit', (event) => {
  if (composing) event.preventDefault();
});
window.addEventListener('scroll', positionDropdown, { passive: true });
window.addEventListener('resize', positionDropdown);
window.visualViewport?.addEventListener('resize', positionDropdown);
window.visualViewport?.addEventListener('scroll', positionDropdown);

// Keep focus on the combobox until the option's native click follows the press.
list.addEventListener('mousedown', (event) => event.preventDefault());
input.addEventListener('keydown', (event) => {
  if (composing || event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeSuggestions();
  } else if (event.key === 'Enter' && selected) {
    event.preventDefault();
    selected.click();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (!input.value.trim()) return;
    event.preventDefault();
    if (list.hidden) scheduleSuggestions(event.key);
    else if (event.key === 'ArrowDown') selectOption(selected?.nextElementSibling ?? list.firstElementChild);
    else selectOption(selected?.previousElementSibling ?? list.lastElementChild);
  }
});

if (typeof document.modelContext?.registerTool === 'function') {
  try {
    await document.modelContext.registerTool({
      name: 'search_station_directory',
      description: japanese
        ? '気象庁の観測所を検索し、観測所ページへのリンクを含む一覧を Markdown で返します。'
        : 'Search the JMA station directory and return matching stations and their page links as Markdown.',
      inputSchema: {
        type: 'object',
        properties: { q: { type: 'string', description: input.labels[0].textContent } },
        required: ['q'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute({ q }, { signal } = {}) {
        const query = typeof q === 'string' && stationQuery(q);
        if (!query) throw new Error('Enter a station search term of up to ' + queryLimit + ' characters.');
        const url = new URL(input.form.action);
        url.pathname += '.md';
        url.searchParams.set('q', query);
        const response = await fetch(url, { mode: 'same-origin', signal });
        if (!response.ok) throw new Error('Station search failed (HTTP ' + response.status + ').');
        if (response.headers.get('Content-Type')?.split(';')[0] !== 'text/markdown') {
          throw new Error('The station directory did not return Markdown.');
        }
        return response.text();
      },
    });
  } catch (error) {
    console.warn('Could not register the WebMCP station search tool.', error);
  }
}
