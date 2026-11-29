import type { Env } from '../env'

const hour = 3_600_000

export function freshnessWindow(now: number) {
  // Time can affect retention on the hour, freshness just after the inclusive
  // :00/:30 boundaries, and the expected history endpoint at :55.
  return [Math.floor(now / hour), Math.ceil(now / (hour / 2)), Math.floor((now - 55 * 60_000) / hour)].join('.')
}

export function cacheable(path: string, url: URL) {
  if (!url.search) return /^(?:\/stations(?:\/\d{5}(?:\/hourly)?)?|\/regions(?:\/[a-z-]+(?:\/rankings\/snowfall\/24h)?)?|\/rankings\/snowfall\/24h)$/.test(path)
  if (/^\/stations\/\d{5}\/hourly$/.test(path)) return /^\?hours=(24|72|168|336)$/.test(url.search)
  return /^(?:\/regions\/[a-z-]+)?\/rankings\/snowfall\/24h$/.test(path) && /^\?limit=(20|100)$/.test(url.search)
}

export async function cacheKey(env: Env, url: URL, format: string, now: number) {
  const { results, meta } = await env.DB.prepare('SELECT version FROM web_revision WHERE id=1').all<{ version: number }>()
  console.log(JSON.stringify({ operation: 'web.cache_revision', rowsRead: meta.rows_read, rowsWritten: 0 }))
  // Read the generation before querying or matching. A slow put after a concurrent
  // publication can only populate the previous generation, never the new one.
  const key = new URL(url)
  key.searchParams.set('__pc_format', format)
  key.searchParams.set('__pc_revision', String(results[0].version))
  key.searchParams.set('__pc_window', freshnessWindow(now))
  key.searchParams.set('__pc_build', env.WORKER_VERSION?.id ?? 'local')
  return new Request(key)
}
