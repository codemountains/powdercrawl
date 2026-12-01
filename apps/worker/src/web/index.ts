import { Hono } from 'hono'
import type { Env } from '../env'
import { SnowData } from '@powdercrawl/snow-data/query'
import { resolveRegionFilter } from '@powdercrawl/snow-data/query/filters'
import { cacheKey, cacheable } from './cache'
import { dataPage } from './data-pages'
import { discovery } from './discovery'
import { guide } from './guide'
import { policyPage } from './policies'
import { conditional, preferredFormat, representation } from './http'
import { canonicalPageUrl, link, localPath, matchSnowfallRanking, snowfallRankingPath, type Locale, type Page } from './model'
import { renderPage } from './render'

export function createWebApp() {
  const app = new Hono<{ Bindings: Env }>()
  app.get('*', async c => {
    const url = new URL(c.req.url)
    const en = url.pathname === '/en' || url.pathname.startsWith('/en/')
    const lang: Locale = en ? 'en' : 'ja'
    const now = Date.now()
    const data = new SnowData(c.env.DB, url.origin, lang, now)
    if (['/llms.txt', '/robots.txt', '/sitemap.xml'].includes(url.pathname)) {
      return (await discovery(url.pathname, url.origin, data))!
    }
    const localizedPath = (en ? url.pathname.slice(3) : url.pathname) || '/'
    const explicitMd = localizedPath.endsWith('.md')
    const path = explicitMd ? localizedPath.slice(0, -3) || '/' : localizedPath
    const format = explicitMd ? 'markdown' : preferredFormat(c.req.header('Accept') ?? null)
    if (!format) return new Response(null, { status: 406, headers: { Vary: 'Accept', 'Cache-Control': 'no-store' } })

    // Redirect the optional query spelling to the same citation URL used by MCP.
    const region = url.searchParams.get('region')
    const ranking = matchSnowfallRanking(path)
    const area = region !== null && ranking && !ranking.region ? resolveRegionFilter(region) : undefined
    if (area && ranking) {
      url.pathname = localPath(snowfallRankingPath(ranking.hours, area.id), lang) + (explicitMd ? '.md' : '')
      url.searchParams.delete('region')
      return c.redirect(url.href, 308)
    }
    const edge = typeof caches !== 'undefined' && cacheable(path, url) ? caches.default : undefined
    const key = edge ? await cacheKey(c.env, url, format, now) : null
    if (edge && key) {
      const cached = await edge.match(key)
      if (cached) {
        const response = new Response(cached.body, cached)
        response.headers.set('Cache-Control', 'public, no-cache, must-revalidate')
        response.headers.set('X-Powdercrawl-Cache', 'hit')
        return conditional(response, c.req.raw)
      }
    }

    const isPolicy = path === '/terms' || path === '/privacy'
    let page: Page | null
    if (isPolicy) {
      let announcedOn: string | null
      try {
        announcedOn = await c.env.DB.prepare('SELECT announced_on FROM policy_publications WHERE revision = 2')
          .first<string>('announced_on')
      } catch (error) {
        console.error('Could not read the policy publication date', error)
        return c.text(lang === 'ja' ? '一時的に表示できません。時間をおいて再度ご確認ください。'
          : 'This page is temporarily unavailable. Please try again later.', 503, { 'Cache-Control': 'no-store' })
      }
      page = policyPage(path, lang, announcedOn, now)
    } else {
      page = guide(path, lang, url.origin)
    }
    let status = 200
    if (!page) {
      try {
        page = await dataPage(data, path, url, lang)
        if (!page) status = 404
      } catch (error) {
        if (!(error instanceof RangeError)) throw error
        status = 400
      }
    }
    if (page === null) {
      const bad = status === 400
      const ja = lang === 'ja'
      const errorPage: Page = {
        title: bad ? (ja ? '検索条件を確認してください' : 'Invalid query') : (ja ? 'ページが見つかりません' : 'Page not found'),
        description: bad
          ? (ja ? '地域名、観測所番号、対象期間、検索条件の範囲をご確認ください。' : 'Check the area, station numbers, time window and filter bounds.')
          : (ja ? '観測所一覧から地点を選べます。' : 'Choose a station from the station directory.'),
        sections: [{ links: [link(ja ? '観測所一覧' : 'Station directory', localPath('/stations', lang))] }],
      }
      page = errorPage
    }
    const headers = new Headers({
      'Content-Type': (format === 'markdown' ? 'text/markdown' : 'text/html') + '; charset=utf-8',
      'Content-Language': lang,
      'X-Content-Type-Options': 'nosniff',
      'Vary': 'Accept',
      'Cache-Control': status !== 200 ? 'no-store' : isPolicy || page.dataset ? 'public, no-cache, must-revalidate' : 'public, max-age=300',
      'Link': '<' + canonicalPageUrl(path, url, lang) + '>; rel="canonical"',
    })
    if (url.search || status !== 200 || format === 'markdown') headers.set('X-Robots-Tag', 'noindex, follow')
    const body = renderPage(page, path, url, lang, format === 'markdown')
    const response = await representation(body, headers, c.req.raw, status)
    if (edge && key && response.status === 200) {
      // Keep browser copies revalidating. The edge copy has a short, bounded life
      // and is addressable only through a versioned, representation-specific key.
      const stored = response.clone()
      stored.headers.set('Cache-Control', 'public, max-age=1800')
      c.executionCtx.waitUntil(edge.put(key, stored))
      response.headers.set('X-Powdercrawl-Cache', 'miss')
    }
    return response
  })
  return app
}
