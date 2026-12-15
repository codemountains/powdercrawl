function initDepthRace(demo) {
  const list = demo.querySelector('ol');
  const pause = demo.querySelector('[data-depth-pause]');
  const time = demo.querySelector('[data-times]');
  const times = time.dataset.times.split(',');
  const rows = [...list.children].map((item) => ({
    item,
    reading: item.querySelector('.depth-reading'),
    bar: item.querySelector('.depth-bar'),
    value: item.querySelector('strong span'),
    depths: item.dataset.depths.split(',').map(Number),
    move: 0,
  }));
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let paused = false;
  let visible = !('IntersectionObserver' in window);
  let frame = 0;
  let interval;
  let animation = null;

  // Move each reading from its old slot while the rank numbers stay in place.
  function draw(progress) {
    for (const row of rows) {
      const depth = row.depths[frame - 1] ?? row.depths[frame];
      const cm = depth + (row.depths[frame] - depth) * progress;
      row.bar.style.setProperty('--cm', cm);
      const text = String(Math.round(cm));
      if (row.value.textContent !== text) row.value.textContent = text;
      const offset = row.move * (1 - progress);
      row.reading.style.transform = offset ? `translateY(${offset * 100}%)` : '';
      // Fade overtaken stations as they pass behind the rising ones.
      row.reading.style.opacity = offset < 0 ? Math.max(0, Math.abs(progress - 0.5) * 3 - 0.5) : '';
    }
  }

  function advance() {
    if (animation !== null) return;
    frame = (frame + 1) % times.length;
    time.textContent = times[frame];
    const previous = rows.slice();
    rows.sort((a, b) => b.depths[frame] - a.depths[frame]);
    rows.forEach((row, rank) => {
      row.move = previous.indexOf(row) - rank;
    });
    list.replaceChildren(...rows.map((row) => row.item));
    // Reset directly on repeat instead of animating a day of snow in reverse.
    if (frame === 0) return draw(1);

    const start = performance.now();
    function tick(now) {
      const t = Math.min(1, Math.max(0, (now - start) / 900));
      draw(t * t * (3 - 2 * t));
      animation = t < 1 ? requestAnimationFrame(tick) : null;
    }
    tick(start);
  }

  function syncPlayback() {
    clearInterval(interval);
    pause.hidden = reducedMotion.matches;
    if (animation !== null) {
      cancelAnimationFrame(animation);
      animation = null;
      draw(1);
    }
    if (!paused && !reducedMotion.matches && !document.hidden && visible) interval = setInterval(advance, 2800);
  }

  pause.addEventListener('click', () => {
    paused = !paused;
    demo.toggleAttribute('data-depth-paused', paused);
    pause.title = paused ? 'Resume snow depth animation' : 'Pause snow depth animation';
    pause.setAttribute('aria-label', pause.title);
    syncPlayback();
  });
  reducedMotion.addEventListener('change', syncPlayback);
  document.addEventListener('visibilitychange', syncPlayback);
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        visible = entries.at(-1).intersectionRatio >= 0.25;
        syncPlayback();
      },
      { threshold: 0.25 },
    );
    observer.observe(demo);
  }
  syncPlayback();
}

document.querySelectorAll('.depth-window').forEach(initDepthRace);
