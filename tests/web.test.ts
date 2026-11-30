import assert from 'node:assert/strict'
import test from 'node:test'
import { cacheable, freshnessWindow } from '../apps/worker/src/web/cache'
import { createWebApp } from '../apps/worker/src/web'
import { preferredFormat } from '../apps/worker/src/web/http'
import { renderPage } from '../apps/worker/src/web/render'
import { discovery } from '../apps/worker/src/web/discovery'
import { guidePaths } from '../apps/worker/src/web/guide'
import { link } from '../apps/worker/src/web/model'
import type { SnowData } from '@powdercrawl/snow-data/query'

const origin = 'https://powder.example'
const app = createWebApp()
const get = (path: string, headers: Record<string, string> = {}) => app.request(origin + path, { headers }, { DB: {} })

test('content negotiation respects media specificity, quality and the md suffix', async () => {
  for (const [accept, format] of [
    ['*/*', 'html'], ['text/html;q=.1, text/markdown', 'markdown'],
    ['text/markdown;q=0, text/*', 'html'], ['text/html;q=0, */*', 'markdown'],
    ['application/json', null], ['text/markdown, text/html', 'markdown'],
  ] as const) assert.equal(preferredFormat(accept), format)

  const md = await get('/en/docs/mcp.md', { accept: 'text/html' })
  assert.equal(md.headers.get('content-type'), 'text/markdown; charset=utf-8')
  assert.equal(md.headers.get('vary'), 'Accept')
  assert.equal(md.headers.get('content-language'), 'en')
  assert.match(await md.text(), /https:\/\/powder.example\/mcp/)
  assert.equal((await get('/docs', { accept: 'application/json' })).status, 406)
})

test('static pages, bilingual navigation, metadata, HEAD and conditional GET', async () => {
  for (const path of guidePaths) {
    for (const prefix of ['', '/en']) {
      const response = await get(prefix + path)
      assert.equal(response.status, 200)
      const body = await response.text()
      assert.match(body, /application\/ld\+json/)
      assert.match(body, /hreflang="en"/)
      assert.match(body, /<link rel="canonical"/)
      assert.match(body, /<main id="main">/)
    }
  }
  const html = await get('/docs')
  const tag = html.headers.get('ETag')!
  assert.equal((await get('/docs', { 'If-None-Match': 'W/' + tag })).status, 304)
  assert.equal((await get('/docs', { accept: 'text/markdown', 'If-None-Match': tag })).status, 200)
  assert.equal((await get('/en/docs', { 'If-None-Match': tag })).status, 200)
  const head = await app.request(origin + '/docs', { method: 'HEAD' }, { DB: {} })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  assert.equal((await get('/en/unknown')).status, 404)
  assert.equal((await get('/stations/48141/hourly?hours=337')).status, 400)
  assert.equal((await get('/rankings/snowfall/24h?limit=0')).status, 400)
  const canonical = await get('/en/rankings/snowfall/24h.md?region=nagano&limit=100')
  assert.equal(canonical.status, 308)
  assert.equal(canonical.headers.get('location'), origin + '/en/regions/nagano/rankings/snowfall/24h.md?limit=100')
})

test('data representation escapes JMA text and query text in markup and JSON-LD', () => {
  const url = new URL(origin + '/stations?q=%3Cscript%3E')
  const station = '</script><script>alert(1)</script> | **'
  const page = { title: station, description: 'JMA', dataset: {}, sections: [
    { search: '" onfocus="bad', table: { headers: ['Station'], rows: [[link(station, '/stations/48141')]] } },
  ] }
  const html = renderPage(page, '/stations', url, 'ja', false)
  assert.ok(!html.includes('</script><script>'))
  assert.ok(!html.includes(' onfocus="bad'))
  assert.match(html, /&lt;script&gt;/)
  const md = renderPage(page, '/stations', url, 'ja', true)
  assert.ok(md.includes('https://powder.example/stations/48141'))
  assert.ok(md.includes('\\| \\*\\*'))
})

test('edge keys change at freshness, retention and scheduled history boundaries', () => {
  const start = Date.UTC(2026, 10, 30)
  const minutes = 60_000
  for (const minute of [90, 120]) {
    const t = start + minute * minutes
    assert.notEqual(freshnessWindow(t), freshnessWindow(t + 1))
  }
  for (const minute of [55, 60]) {
    const t = start + minute * minutes
    assert.notEqual(freshnessWindow(t - 1), freshnessWindow(t))
  }
  const canCache = (path: string) => {
    const url = new URL(path, origin)
    return cacheable(url.pathname, url)
  }
  assert.ok(canCache('/stations/48141/hourly?hours=336'))
  assert.ok(canCache('/regions/nagano/rankings/snowfall/24h?limit=100'))
  assert.ok(!canCache('/stations?q=Hakuba'))
  assert.ok(!canCache('/stations/48141/hourly?hours=1234'))
  assert.ok(!canCache('/stations/48141?__pc_format=markdown'))
})

test('sitemap includes fixed localized station, history and regional ranking URLs', async () => {
  const data = { stationIds: async () => ['48141'], regions: async () => [{ id: 'nagano' }] } as unknown as SnowData
  const xml = await (await discovery('/sitemap.xml', origin, data))!.text()
  for (const prefix of ['', '/en']) {
    for (const path of ['/stations/48141', '/stations/48141/hourly', '/regions/nagano', '/regions/nagano/rankings/snowfall/24h']) {
      assert.ok(xml.includes('<loc>' + origin + prefix + path + '</loc>'))
    }
  }
  for (const path of ['/llms.txt', '/robots.txt']) {
    assert.ok((await (await discovery(path, origin, data))!.text()).includes(origin + '/sitemap.xml'))
  }
})

test('station history distinguishes no snow phenomenon, zero and missing in both formats and languages', async t => {
  const { SnowData } = await import('@powdercrawl/snow-data/query')
  const station = { id: '48141', name: '白馬', nameEn: 'Hakuba', kana: 'ハクバ', address: '白馬村',
    prefecture: '長野県', prefectureId: 'nagano', region: '中部地方', regionId: 'chubu',
    latitude: 36.7, longitude: 137.86, elevation: 703, url: origin + '/stations/48141' }
  const fresh = { state: 'observed', value: 0, unit: 'cm', quality: 8, freshness: 'fresh', sourceUrl: null } as const
  const states = [
    { ...fresh, state: 'no_phenomenon', value: null },
    fresh,
    { ...fresh, state: 'missing', value: null, quality: 1, freshness: 'missing' },
  ] as const
  const observations = states.map((snowDepth, index) => ({
    observedAt: new Date(Date.UTC(2026, 10, 30, index)).toISOString(),
    fetchedAt: null, publishedAt: null, snowDepth, snowfall24h: fresh,
  }))
  t.mock.method(SnowData.prototype, 'history', async () => ({
    station, observations, availableFrom: observations[0].observedAt, availableTo: observations[2].observedAt, hours: 3,
  }))
  for (const [prefix, none, missing] of [['', '現象なし', '欠測'], ['/en', 'No snow phenomenon', 'missing']]) {
    for (const accept of ['text/html', 'text/markdown']) {
      const response = await get(prefix + '/stations/48141/hourly?hours=3', { accept })
      assert.equal(response.status, 200)
      const body = await response.text()
      for (const value of [none, '0 cm', '— · ' + missing]) assert.ok(body.includes(value))
    }
  }
})

test('station directory follows the MCP limit and offset and preserves filters when paging', async t => {
  const { SnowData } = await import('@powdercrawl/snow-data/query')
  const search = t.mock.method(SnowData.prototype, 'search', async () => ({ total: 50, stations: [] }))
  assert.equal((await get('/stations')).status, 200)
  assert.deepEqual(search.mock.calls[0].arguments[0], { query: '', region: undefined, limit: 20, offset: 0 })
  const md = await get('/en/stations.md?q=Nagano&limit=5&offset=7')
  assert.equal(md.status, 200)
  assert.deepEqual(search.mock.calls[1].arguments[0], { query: 'Nagano', region: undefined, limit: 5, offset: 7 })
  const body = await md.text()
  assert.ok(body.includes('[Previous page](' + origin + '/en/stations?q=Nagano&limit=5&offset=2)'))
  assert.ok(body.includes('[Next page](' + origin + '/en/stations?q=Nagano&limit=5&offset=12)'))
  for (const query of ['offset=-1', 'offset=1.5', 'limit=0', 'limit=101', 'offset=9007199254740992']) {
    assert.equal((await get('/stations?' + query)).status, 400)
  }
})
