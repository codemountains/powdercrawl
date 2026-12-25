import { closeSuggestions } from './station-search.js';

const searchBox = document.querySelector('.search-box');
const fields = new Map([...searchBox.querySelectorAll('form')].map((form) => [form.dataset.target, form.elements.q]));

for (const field of fields.values()) {
  const button = [...field.form.elements].find((element) => element.type === 'submit');
  const sync = () => {
    button.disabled = !field.validity.valid;
  };
  sync();
  window.addEventListener('pageshow', sync);
  field.addEventListener('input', sync);
}

// Each target has its own form, so the station form stays independent. Carry the text across.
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
