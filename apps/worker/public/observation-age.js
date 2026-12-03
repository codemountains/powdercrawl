const observationAges = document.querySelectorAll('[data-observed-at]')

if (observationAges.length) {
  const japanese = document.documentElement.lang === 'ja'
  let timer

  function refresh() {
    clearTimeout(timer)
    if (document.hidden) return
    const now = Date.now()
    for (const element of observationAges) {
      const minutes = Math.max(0, Math.floor((now - Date.parse(element.dataset.observedAt)) / 60_000))
      element.textContent = japanese ? minutes + '分前' : minutes + (minutes === 1 ? ' minute ago' : ' minutes ago')
    }
    timer = setTimeout(refresh, 60_000 - (now % 60_000))
  }

  document.addEventListener('visibilitychange', refresh)
  refresh()
}
