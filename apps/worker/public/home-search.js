const input = document.querySelector('#station-query');
const searchBox = document.querySelector('.search-box');
const fields = new Map([...searchBox.querySelectorAll('form')].map((form) => [form.dataset.target, form.elements.q]));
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
  const field = searchBox.getBoundingClientRect();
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
  return value.normalize('NFKC').trim();
}

function scheduleSuggestions(openingKey) {
  closeSuggestions();
  const query = stationQuery(input.value);
  if (composing || document.activeElement !== input || !query || query.length > queryLimit) return;
  timer = setTimeout(showSuggestions, 100, query, revision, openingKey);
}

for (const field of fields.values()) {
  const button = [...field.form.elements].find((element) => element.type === 'submit');
  const sync = () => {
    button.disabled = !field.validity.valid;
  };
  sync();
  window.addEventListener('pageshow', sync);
  field.addEventListener('input', sync);
}

// Each target has its own form, so the station form (including WebMCP) stays independent. Carry the text across.
const checkedField = () => fields.get(searchBox.querySelector('[name="target"]:checked').value);
let activeField = checkedField();
window.addEventListener('pageshow', () => {
  activeField = checkedField();
});
searchBox.querySelector('.search-target').addEventListener('change', () => {
  closeSuggestions();
  const next = checkedField();
  next.value = activeField.value;
  activeField = next;
  next.dispatchEvent(new Event('input'));
});
input.addEventListener('focus', () => scheduleSuggestions());
input.addEventListener('input', () => scheduleSuggestions());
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

function retryAfterInstruction(value) {
  const fallback = 'Wait before retrying.';
  if (!value) return fallback;
  if (/^\d+$/.test(value)) return 'Wait ' + value + ' seconds before retrying.';

  // Normalize the two obsolete HTTP-date forms to IMF-fixdate (RFC 9110 §5.6.7).
  const rfc850 =
    /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-(\w{3})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/.exec(
      value,
    );
  const asctime = /^(\w{3}) (\w{3}) (\d{2}| \d) (\d{2}:\d{2}:\d{2}) (\d{4})$/.exec(value);
  let canonical = value;
  if (rfc850) {
    const [, weekday, day, month, shortYear, time] = rfc850;
    const cutoff = new Date();
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() + 50);
    const cutoffYear = cutoff.getUTCFullYear();
    let year = cutoffYear - ((cutoffYear - Number(shortYear)) % 100);
    const leapSecond = time === '23:59:60';
    const candidate =
      Date.parse(`${day} ${month} ${year} ${leapSecond ? '23:59:59' : time} GMT`) + (leapSecond ? 1000 : 0);
    if (candidate > cutoff.getTime()) year -= 100;
    canonical = `${weekday.slice(0, 3)}, ${day} ${month} ${year} ${time} GMT`;
  } else if (asctime) {
    const [, weekday, month, day, time, year] = asctime;
    canonical = `${weekday}, ${day.trim().padStart(2, '0')} ${month} ${year} ${time} GMT`;
  }
  // Date has no leap seconds. Validate the preceding second, but retain the server's timestamp.
  const check = canonical.replace(' 23:59:60 GMT', ' 23:59:59 GMT');
  if (!/ \d{4} /.test(check) || new Date(check).toUTCString() !== check) return fallback;
  return 'Retry at or after ' + canonical + '.';
}

async function searchStationDirectory(args, { signal } = {}) {
  if (typeof args?.q !== 'string' || Object.keys(args).length !== 1) {
    return { error: 'invalid_query', message: 'Pass only q, a string containing a station name, number or place.' };
  }
  const query = stationQuery(args.q);
  if (!query) {
    return { error: 'invalid_query', message: 'The search term is blank. Enter a station name, number or place.' };
  }
  if (query.length > queryLimit) {
    return {
      error: 'invalid_query',
      message: 'The search term is too long. Shorten q to at most ' + queryLimit + ' characters.',
    };
  }
  const url = new URL(input.form.action);
  url.pathname += '.md';
  url.searchParams.set('q', query);
  try {
    const response = await fetch(url, { mode: 'same-origin', signal });
    if (response.status === 429) {
      const action = retryAfterInstruction(response.headers.get('Retry-After'));
      return { error: 'rate_limited', message: 'Too many station searches (HTTP 429). ' + action };
    }
    if (!response.ok) {
      return {
        error: 'directory_unavailable',
        message: 'Station search failed (HTTP ' + response.status + '). Try again later.',
      };
    }
    if (response.headers.get('Content-Type')?.split(';')[0] !== 'text/markdown') {
      return {
        error: 'directory_unavailable',
        message: 'The station directory did not return Markdown. Try again later.',
      };
    }
    return await response.text();
  } catch (error) {
    if (signal?.aborted) throw error;
    return {
      error: 'directory_unavailable',
      message: 'Could not read the station directory. Check the connection and retry.',
    };
  }
}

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
      execute: searchStationDirectory,
    });
  } catch (error) {
    console.warn('Could not register the WebMCP station search tool.', error);
  }
}

function startTyping(input) {
  const typing = input.form.querySelector('.query-typing');
  if (!typing?.dataset.examples) return;
  const examples = JSON.parse(typing.dataset.examples);
  if (!examples.length) return;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const typingDelays = { typing: 140, hold: 1800, deleting: 70, gap: 400 };
  let exampleIndex = 0;
  let typed = 0;
  let typingPhase = 'typing';
  let typingTimer = null;
  let typingOnScreen = !('IntersectionObserver' in window);

  function resetTyping() {
    exampleIndex = 0;
    typed = 0;
    typingPhase = 'typing';
    typing.textContent = '';
  }

  function typeNextStep() {
    typingTimer = null;
    switch (typingPhase) {
      case 'typing':
        typed += 1;
        if (typed === [...examples[exampleIndex]].length) typingPhase = 'hold';
        break;
      case 'hold':
        typingPhase = 'deleting';
        break;
      case 'deleting':
        typed -= 1;
        if (typed === 0) typingPhase = 'gap';
        break;
      default:
        exampleIndex = (exampleIndex + 1) % examples.length;
        typingPhase = 'typing';
    }
    typing.textContent = [...examples[exampleIndex]].slice(0, typed).join('');
    syncTyping();
  }

  function syncTyping() {
    const idle = !reducedMotion.matches && document.activeElement !== input && !input.value;
    if (!idle) resetTyping();
    input.form.toggleAttribute('data-typing', idle);
    typing.hidden = !idle;
    if (!idle || !typingOnScreen || document.hidden) {
      clearTimeout(typingTimer);
      typingTimer = null;
    } else if (typingTimer === null) {
      typingTimer = setTimeout(typeNextStep, typingDelays[typingPhase]);
    }
  }

  input.addEventListener('focus', syncTyping);
  input.addEventListener('blur', syncTyping);
  input.addEventListener('input', syncTyping);
  reducedMotion.addEventListener('change', syncTyping);
  document.addEventListener('visibilitychange', syncTyping);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      typingOnScreen = entries[entries.length - 1].isIntersecting;
      syncTyping();
    }).observe(input.form);
  }
  syncTyping();
}

try {
  for (const field of fields.values()) startTyping(field);
} catch (error) {
  console.warn('Could not start the search typing.', error);
}
