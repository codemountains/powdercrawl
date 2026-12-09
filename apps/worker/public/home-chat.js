function initChatDemo(demo) {
  const composer = demo.querySelector('[data-chat-composer]');
  if (!composer || !demo.querySelector('[data-chat-turn]')) return;
  const draftMention = composer.querySelector('[data-chat-draft-mention]');
  const draftText = composer.querySelector('[data-chat-draft-text]');
  const scenes = [...demo.querySelectorAll('[data-chat-scene]')].map((element) => {
    const turns = [...element.querySelectorAll('[data-chat-turn]')].map((turn) => {
      // A scheduled turn has no question: the AI speaks first.
      const question = turn.querySelector('[data-chat-question]');
      const mention = question?.querySelector('strong')?.textContent ?? '';
      const prompt = question?.querySelector('[data-chat-prompt]').textContent ?? '';
      return {
        element: turn,
        question,
        pending: turn.querySelector('[data-chat-pending]'),
        answer: turn.querySelector('[data-chat-answer]'),
        characters: [...(mention ? mention + ' ' : ''), ...prompt],
        mentionLength: mention.length,
      };
    });
    return { element, turns, link: element.querySelector('a') };
  });
  const pause = demo.querySelector('[data-chat-pause]');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  let selected = 0;
  let turnIndex = 0;
  let phase = 'typing';
  let typed = 0;
  let paused = false;
  let visible = !('IntersectionObserver' in window);
  let remaining = 0;
  let deadline = 0;
  let timer = null;

  function schedule() {
    deadline = performance.now() + remaining;
    timer = setTimeout(advance, remaining);
  }

  function syncPlayback() {
    const suspended = paused || !visible || document.hidden || reducedMotion.matches || demo.matches(':has(a:focus)');
    demo.toggleAttribute('data-chat-suspended', suspended);
    demo.toggleAttribute('data-chat-paused', paused);
    const label = paused ? pause.dataset.resumeLabel : pause.dataset.pauseLabel;
    pause.setAttribute('aria-label', label);
    pause.title = label;

    if (suspended && timer !== null) {
      clearTimeout(timer);
      timer = null;
      remaining = Math.max(0, deadline - performance.now());
    } else if (!suspended && timer === null) {
      schedule();
    }
  }

  function showPhase(nextPhase) {
    phase = nextPhase;
    const staticView = reducedMotion.matches;
    demo.toggleAttribute('data-chat-enhanced', !staticView);
    demo.toggleAttribute('data-chat-typing', !staticView && turnIndex === 0 && phase === 'typing');
    demo.removeAttribute('data-chat-has-draft');
    composer.hidden = staticView;
    pause.hidden = staticView;
    typed = 0;
    draftMention.textContent = '';
    draftText.textContent = '';
    scenes.forEach((scene, index) => {
      scene.element.toggleAttribute('data-chat-concealed', !staticView && index !== selected);
      scene.turns.forEach((turn, i) => {
        const current = !staticView && index === selected && i === turnIndex;
        turn.element.toggleAttribute('data-chat-concealed', !staticView && i > turnIndex);
        turn.question?.toggleAttribute('data-chat-concealed', current && phase === 'typing');
        turn.pending.hidden = !current || phase !== 'pending';
        turn.answer.toggleAttribute('data-chat-concealed', current && phase !== 'answer');
      });
      scene.link.inert =
        !staticView && (index !== selected || turnIndex < scene.turns.length - 1 || phase !== 'answer');
    });

    const scene = scenes[selected];
    const turn = scene.turns[turnIndex];
    const rankedAnswer = turn.answer.querySelector('.chat-ranking');
    let answerDuration = rankedAnswer ? 3500 : 1500;
    if (turnIndex === scene.turns.length - 1) answerDuration = rankedAnswer ? 5000 : 3750;
    // Without a question to read, the query waits longer so the schedule notice can be read first.
    const durations = { typing: 150, question: 250, pending: turn.question ? 400 : 1200, answer: answerDuration };
    remaining = durations[phase];
    syncPlayback();
  }

  function typeCharacter() {
    const { characters, mentionLength } = scenes[selected].turns[turnIndex];
    if (typed === characters.length) {
      showPhase('question');
      return;
    }
    const target = typed < mentionLength ? draftMention : draftText;
    const character = characters[typed];
    target.textContent += character;
    typed += 1;
    if (typed === 1) demo.setAttribute('data-chat-has-draft', '');

    if (typed === characters.length) remaining = 220;
    else if (typed === mentionLength) remaining = 105;
    else remaining = /[\s、,]/.test(character) ? 60 : 35;
    schedule();
  }

  // A turn opens by typing its question, or, when the AI speaks first, by querying.
  function openingPhase() {
    return scenes[selected].turns[turnIndex].question ? 'typing' : 'pending';
  }

  function advance() {
    timer = null;
    if (phase === 'typing') typeCharacter();
    else if (phase === 'question') showPhase('pending');
    else if (phase === 'pending') showPhase('answer');
    else {
      turnIndex += 1;
      if (turnIndex === scenes[selected].turns.length) {
        selected = (selected + 1) % scenes.length;
        turnIndex = 0;
      }
      showPhase(openingPhase());
    }
  }

  function restart() {
    clearTimeout(timer);
    timer = null;
    selected = 0;
    turnIndex = 0;
    showPhase(openingPhase());
  }

  pause.addEventListener('click', () => {
    paused = !paused;
    syncPlayback();
  });
  demo.addEventListener('focusin', syncPlayback);
  demo.addEventListener('focusout', () => queueMicrotask(syncPlayback));
  reducedMotion.addEventListener('change', restart);
  document.addEventListener('visibilitychange', syncPlayback);
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        visible = entry.isIntersecting && entry.intersectionRatio >= 0.15;
        syncPlayback();
      },
      { threshold: 0.15 },
    );
    observer.observe(demo);
  }
  restart();
}

document.querySelectorAll('[data-chat-demo]').forEach(initChatDemo);
