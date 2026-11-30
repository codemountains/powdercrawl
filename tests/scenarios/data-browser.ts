import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { chromium, type Browser, type Page } from 'playwright-core'
import { createWebApp } from '../../apps/worker/src/web'
import { applyMigrations } from '../support/migrations.mjs'

const origin = 'https://powder.example'
const assets = new URL('../../apps/worker/public/', import.meta.url)
const app = createWebApp()
let runtime: Miniflare
let db: D1Database
let browser: Browser

before(async () => {
  browser = await chromium.launch({ channel: 'chrome' })
  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: 'export default { fetch() { return new Response() } }', d1Databases: ['DB'],
  }))
  db = await runtime.getD1Database('DB')
  await applyMigrations(db)
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000
  await db.prepare(`INSERT INTO observations
    (station_id, observed_at, snow_depth, snow_depth_quality, snow_depth_status, snowfall_24h,
     snowfall_24h_quality, snowfall_24h_status, extras, fetched_at, published_at)
    SELECT id, ?, 47, 8, 'observed', 0, 5, 'observed', '{}', ?, ?
    FROM stations WHERE id IN ('48141', '48031')`).bind(hour, hour, hour).run()
})
after(async () => { await Promise.all([runtime?.dispose(), browser?.close()]) })

async function serveData(page: Page) {
  await page.route(origin + '/**', async route => {
    const url = new URL(route.request().url())
    if (route.request().isNavigationRequest()) {
      const response = await app.request(url.href, {}, { DB: db })
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() })
    }
    return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), assets)) })
  })
}

async function checkDataTable(page: Page, expectedValue: string) {
  const main = page.getByRole('main')
  const table = main.getByRole('table', { name: /\S/ }).filter({ hasText: expectedValue }).first()
  assert.ok(await table.isVisible(), page.url())
  assert.ok(await table.getByRole('columnheader').count())
  const markdown = main.getByRole('link', { name: /Markdown/i }).first()
  assert.ok(await markdown.isVisible())
  const href = await markdown.getAttribute('href')
  assert.ok(href)
  const target = new URL(href, page.url())
  const current = new URL(page.url())
  assert.equal(target.pathname, current.pathname + '.md')
  assert.deepEqual([...target.searchParams].sort(), [...current.searchParams].sort())
  assert.ok(await markdown.evaluate(link => {
    const firstTable = link.closest('main')?.querySelector('table')
    return firstTable && Boolean(link.compareDocumentPosition(firstTable) & Node.DOCUMENT_POSITION_FOLLOWING)
  }), 'Markdown is available before the observation table')
  assert.ok(await main.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url())
  return table
}

for (const { prefix, name, width } of [
  { prefix: '', name: '白馬', width: 320 }, { prefix: '/en', name: 'Hakuba', width: 1280 },
]) {
  test(`station search, hourly history and source data work without JavaScript at ${width}px (${name})`, async t => {
    const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width, height: 800 } })
    t.after(() => page.close())
    await serveData(page)
    await page.goto(origin + prefix + '/stations?region=nagano')
    const query = page.getByRole('searchbox')
    await query.fill(name)
    await query.press('Enter')
    const results = await checkDataTable(page, name)
    const filters = new URL(page.url()).searchParams
    assert.equal(filters.get('region'), 'nagano')
    assert.equal(filters.get('q'), name)
    await results.getByRole('link', { name: new RegExp(name) }).click()
    const station = prefix + '/stations/48141'
    assert.equal(new URL(page.url()).pathname, station)
    await checkDataTable(page, '47 cm')

    const main = page.getByRole('main')
    await main.locator('a[href$="/48141/daily"]').first().click()
    await main.locator('a[href$="?days=14"]').click()
    const daily = await checkDataTable(page, prefix ? 'missing' : '欠測')
    assert.equal(await daily.locator('tbody tr').count(), 14)
    await main.locator('a[href$="/48141/hourly"]').first().click()
    await main.locator('a[href$="?hours=24"]').first().click()
    const history = await checkDataTable(page, '47 cm')
    assert.equal(new URL(page.url()).searchParams.get('hours'), '24')
    assert.equal(await history.locator('tbody tr').count(), 24)
    assert.ok(await history.locator('time[datetime]').count())
    if (width === 320) {
      const scroll = history.locator('xpath=ancestor::*[@role="region" and @tabindex][1]')
      assert.ok(await scroll.evaluate(el => el.scrollWidth > el.clientWidth))
      await scroll.press('ArrowRight')
      // Page-side animation callbacks are disabled with JavaScript. Poll from the test process.
      for (let i = 0; i < 30 && await scroll.evaluate(el => el.scrollLeft === 0); i++) await delay(30)
      assert.ok(await scroll.evaluate(el => el.scrollLeft > 0), 'ArrowRight scrolls the history table')
    }
    const translated = (prefix ? '' : '/en') + '/stations/48141/hourly'
    await page.locator('header a[hreflang]').click()
    assert.equal(page.url(), origin + translated + '?hours=24')
    await checkDataTable(page, '47 cm')
    await main.getByRole('link', { name: /Markdown/i }).first().click()
    assert.equal(page.url(), origin + translated + '.md?hours=24')
    const markdown = await page.locator('body').innerText()
    assert.match(markdown, /47 cm/)
    assert.ok(markdown.split('\n|')[0].includes(origin + translated + '?hours=24'))
  })
}

test('a regional ranking keeps its region when changing the result count', async t => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 800 } })
  t.after(() => page.close())
  await serveData(page)
  await page.goto(origin + '/en/regions')
  const regions = await checkDataTable(page, 'Nagano')
  await regions.getByRole('link', { name: 'Nagano', exact: true }).click()
  await checkDataTable(page, '47 cm')
  const ranking = '/en/regions/nagano/rankings/snowfall/24h'
  const main = page.getByRole('main')
  await main.locator('a[href$="' + ranking + '"]').click()
  await main.locator('a[href$="?limit=100"]').click()
  assert.equal(page.url(), origin + ranking + '?limit=100')
  const ranked = await checkDataTable(page, 'Hakuba')
  assert.deepEqual(await ranked.locator('tbody tr td:first-child').allTextContents(), ['1', '1'])
  const schema = JSON.parse(await page.locator('script[type="application/ld+json"]').innerText())
  assert.deepEqual(schema.variableMeasured.map((metric: { name: string }) => metric.name), ['Official 24-hour snowfall'])
  const row = ranked.getByRole('row').filter({ hasText: 'Hakuba' })
  assert.match(await row.innerText(), /0 cm/)
  assert.ok(await row.locator('a[href*="jma.go.jp"]').count())
})
