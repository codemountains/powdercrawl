import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright-core'
import { createWebApp } from '../../apps/worker/src/web'

const origin = 'https://powder.example'
const app = createWebApp()
const assets = new URL('../../apps/worker/public/', import.meta.url)
let browser: Browser

before(async () => { browser = await chromium.launch({ channel: 'chrome' }) })
after(async () => { await browser?.close() })

async function serveHome(page: Page) {
  await page.route(origin + '/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/' || url.pathname === '/en') {
      const response = await app.request(url.href, {}, { DB: {} })
      assert.equal(response.status, 200)
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: await response.text() })
    }
    return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), assets)) })
  })
}

test('Tab leaves the mobile menu unobscured and Escape restores the toggle focus', async t => {
  const page = await browser.newPage({ viewport: { width: 375, height: 568 } })
  t.after(() => page.close())
  await serveHome(page)
  await page.goto(origin)
  const menu = page.locator('.home-mobile-nav')
  const toggle = menu.locator('summary')
  await toggle.press('Enter')
  await menu.getByRole('link', { name: /GitHub/ }).press('Tab')
  assert.equal(await menu.getAttribute('open'), null)
  assert.equal(await page.locator('.connect-trigger').evaluate(button => button === document.activeElement), true)

  await toggle.press('Enter')
  await menu.getByRole('link').first().press('Escape')
  assert.equal(await menu.getAttribute('open'), null)
  assert.equal(await toggle.evaluate(element => element === document.activeElement), true)
})

for (const width of [320, 1308]) {
  test(`chat initialization preserves layout and paused conversations stay readable at ${width}px`, async t => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: 'no-preference' })
    t.after(() => page.close())
    await serveHome(page)
    const script = Promise.withResolvers<void>()
    await page.route('**/home-chat.js', async route => { await script.promise; await route.fallback() })
    await page.goto(origin + '/#chat-title', { waitUntil: 'commit' })
    const demo = page.locator('[data-chat-demo]')
    const faq = page.locator('.home-faq')
    const layout = async () => ({
      chatHeight: await demo.evaluate(element => element.getBoundingClientRect().height),
      faqTop: await faq.evaluate(element => element.getBoundingClientRect().top + scrollY),
    })
    let initial
    try {
      await faq.waitFor()
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].every(link => link.sheet))
      await page.evaluate(() => document.fonts.ready.then(() => true))
      initial = await layout()
    } finally {
      script.resolve()
    }
    const pause = demo.getByRole('button', { name: '一時停止' })
    await pause.click()
    assert.equal(await demo.getAttribute('data-chat-typing'), '')
    const paused = await layout()
    assert.ok(Math.abs(paused.chatHeight - initial.chatHeight) <= 1, JSON.stringify({ initial, paused }))
    assert.ok(Math.abs(paused.faqTop - initial.faqTop) <= 1, JSON.stringify({ initial, paused }))
    const transcript = await demo.ariaSnapshot()
    assert.match(transcript, /白馬で雪が降っているか教えて/)
    assert.match(transcript, /過去12時間で35cm/)
    assert.match(transcript, /中部エリアで一番雪が降っている場所/)
    assert.match(transcript, /白馬がおすすめ/)
    await demo.getByRole('button', { name: '再開' }).click()
    await pause.waitFor()
  })
}

for (const mode of ['no JavaScript', 'reduced motion'] as const) {
  test(`both conversations are visible in reading order with ${mode}`, async t => {
    const page = await browser.newPage({
      javaScriptEnabled: mode !== 'no JavaScript',
      reducedMotion: mode === 'reduced motion' ? 'reduce' : 'no-preference',
      viewport: { width: 375, height: 568 },
    })
    t.after(() => page.close())
    await serveHome(page)
    await page.goto(origin + '/en')
    assert.equal(await page.locator('[data-chat-pause]').isVisible(), false)
    const answers = page.locator('[data-chat-answer]')
    assert.equal(await answers.count(), 2)
    const first = await answers.first().boundingBox()
    const second = await answers.last().boundingBox()
    assert.ok(first && second)
    assert.ok(first.height > 0 && second.height > 0 && first.y + first.height <= second.y)
  })
}
