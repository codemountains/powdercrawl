import { hourlyWindowKey } from '@powdercrawl/snow-data/query/hourly-time'
import { expectedSeasonDate } from '@powdercrawl/snow-data/jma/season'
import { matchSnowfallRanking, showsObservationAge } from './model'
import type { Env } from '../env'

export function cacheable(path: string, url: URL) {
  if (matchSnowfallRanking(path)) return !url.search || /^\?limit=(10|20|100)$/.test(url.search)
  if (!url.search) return /^(?:\/stations(?:\/\d{5}(?:\/(?:hourly|daily|statistics))?)?|\/regions(?:\/[a-z-]+)?|\/rankings)$/.test(path)
  if (/^\/stations\/\d{5}\/hourly$/.test(path)) return /^\?hours=(24|72|168|336)$/.test(url.search)
  if (/^\/stations\/\d{5}\/daily$/.test(path)) return /^\?days=(7|14|30)$/.test(url.search)
  return false
}

export async function cacheKey(env: Env, url: URL, format: string, now: number) {
  const { results, meta } = await env.DB.prepare('SELECT version FROM web_revision WHERE id=1').all<{ version: number }>()
  console.log(JSON.stringify({ operation: 'web.cache_revision', rowsRead: meta.rows_read, rowsWritten: 0 }))
  // Read the generation before querying or matching. A slow put after a concurrent
  // publication can only populate the previous generation, never the new one.
  const key = new URL(url)
  key.searchParams.set('__pc_format', format)
  key.searchParams.set('__pc_revision', String(results[0].version))
  key.searchParams.set('__pc_window', hourlyWindowKey(now))
  const path = url.pathname.replace(/^\/en\//, '/').replace(/\.md$/, '')
  if (showsObservationAge(path)) key.searchParams.set('__pc_minute', String(Math.floor(now / 60_000)))
  if (/\/stations\/\d{5}(?:\.md)?$/.test(url.pathname)) key.searchParams.set('__pc_season', expectedSeasonDate(now))
  key.searchParams.set('__pc_build', env.WORKER_VERSION?.id ?? 'local')
  return new Request(key)
}
