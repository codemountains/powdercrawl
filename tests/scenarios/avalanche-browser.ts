import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { createMcpApp } from '../../apps/worker/src/mcp';
import { createWebApp } from '../../apps/worker/src/web';
import { avalancheEnv } from '../support/avalanche';

const origin = 'https://powder.example';
const now = Date.parse('2026-12-25T21:59:00+09:00');
const env = avalancheEnv(now);
const web = createWebApp();
const mcp = createMcpApp();
// Fix the time only inside the apps. Playwright runs in this process and advances the page clock by the
// gap between Node's clock and the browser's, so a fixed Date.now() here would move the page to real time.
const appTime = new AsyncLocalStorage<number>();

async function rpc(method: string, params: Record<string, unknown>, ui = true) {
  const version = '2026-07-28';
  const meta = {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
    'io.modelcontextprotocol/clientCapabilities': ui
      ? { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } }
      : {},
  };
  const response = await appTime.run(now, () =>
    mcp.request(
      origin + '/mcp',
      {
        method: 'POST',
        headers: {
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          'mcp-protocol-version': version,
          'mcp-method': method,
          'mcp-name': String(params.name ?? params.uri),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta } }),
      },
      env,
      { waitUntil() {} } as ExecutionContext,
    ),
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.ok(body.result && !body.result.isError);
  return body.result;
}

test('the Web page and sandboxed MCP view show the same JAN card until 22:00 JST', async (t) => {
  const realNow = Date.now;
  t.mock.method(Date, 'now', () => appTime.getStore() ?? realNow());
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const resource = await rpc('resources/read', { uri: 'ui://powdercrawl/avalanche-v2.html' });
  for (const [lang, expiry, linkWidth] of [
    ['ja', 'timer', 1140],
    ['en', 'timer', 1140],
    ['ja', 'focus', 375],
    ['en', 'poll', 375],
  ] as const) {
    const page = await browser.newPage({ viewport: { width: 1140, height: 900 } });
    page.setDefaultTimeout(5000);
    await page.clock.install({ time: now });
    const preview = process.env.AVALANCHE_PREVIEW && expiry === 'timer';
    async function reachExpiry(inFrame: boolean) {
      if (expiry === 'timer') return page.clock.fastForward(60_000);
      // Sleep advances wall time without running the original timeout or firing visibilitychange.
      await page.clock.setSystemTime(now + 60_000);
      if (expiry === 'poll') return page.clock.fastForward(15_000);
      const view = inFrame ? page.frameLocator('iframe') : page;
      await view.locator('body').evaluate(() => window.dispatchEvent(new Event('focus')));
    }
    const sampleLabel =
      '<div style="background:#193450;color:white;padding:8px;text-align:center;font-weight:bold">架空データによる表示例 · Sample data only</div>';
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/frame')
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: resource.contents[0].text });
      if (url.pathname === '/refresh')
        return route.fulfill({ json: await rpc('tools/call', route.request().postDataJSON()) });
      if (url.pathname === '/host') {
        const args = { region: 'demo', lang: url.searchParams.get('lang') };
        const hostResult = await rpc('tools/call', { name: 'show_avalanche_danger', arguments: args });
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<script>
      addEventListener('message',async({source,data})=>{
        const send=message=>source.postMessage({jsonrpc:'2.0',...message},'*');
        if(data.method==='ui/initialize')send({id:data.id,result:{protocolVersion:data.params.protocolVersion,hostCapabilities:{serverTools:{},openLinks:{}}}});
        if(data.method==='ui/notifications/initialized'){
          send({method:'ui/notifications/tool-input',params:{arguments:${JSON.stringify(args)}}});
          send({method:'ui/notifications/tool-result',params:${JSON.stringify(hostResult)}});
        }
        if(data.method==='tools/call'){
          const response=await fetch('/refresh',{method:'POST',body:JSON.stringify(data.params)});
          send({id:data.id,result:await response.json()});
        }
        if(data.method==='ui/open-link')document.querySelector('output').textContent=data.params.url;
      });
      </script><output></output><iframe sandbox="allow-scripts" style="border:0;width:450px;height:680px" src="/frame"></iframe>`,
        });
      }
      if (!url.pathname.endsWith('/avalanche')) {
        if (!/^\/(?:[\w.-]+\.(?:css|js|svg|png|ico)|(?:clients|fonts)\/[\w.-]+\.(?:woff2|svg))$/.test(url.pathname))
          return route.abort();
        return route.fulfill({ path: 'apps/worker/public' + url.pathname });
      }
      const response = await appTime.run(now, () => web.request(url.href, {}, env));
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: await response.text(),
        status: response.status,
      });
    });
    const path = (lang === 'ja' ? '' : '/en') + '/avalanche';
    await page.goto(origin + path);
    await page.locator('input[name="region"]').fill('demo');
    await page.locator('input[name="region"]').press('Enter');
    await page.locator('#jan-current table').waitFor();
    assert.equal(await page.locator('tbody tr').count(), 3);
    const values = await page.locator('tbody').innerText();
    assert.ok(values.includes(lang === 'ja' ? '評価なし' : 'No Rating'));
    assert.equal(
      await page
        .locator('tbody b')
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgb(247, 148, 30)',
    );
    if (preview) {
      await page.evaluate((label) => document.body.insertAdjacentHTML('afterbegin', label), sampleLabel);
      await page.screenshot({ path: '.tmp/avalanche-web-' + lang + '.png', fullPage: true });
    }
    await page.setViewportSize({ width: 375, height: 815 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
    if (linkWidth === 1140) await page.setViewportSize({ width: linkWidth, height: 900 });
    const direct = await rpc(
      'tools/call',
      { name: 'show_avalanche_danger', arguments: { query: '白馬岳', lang } },
      false,
    );
    await page.goto(direct.structuredContent.url);
    await page.locator('#avalanche-card:target table').waitFor();
    await page.waitForFunction(() => {
      const top = document.querySelector('.site-header')!.getBoundingClientRect().bottom;
      const heading = document.querySelector('#avalanche-card h2')!.getBoundingClientRect();
      const table = document.querySelector('#avalanche-card table')!.getBoundingClientRect();
      return window.scrollY > 0 && heading.top >= top && table.bottom <= window.innerHeight;
    });
    if (process.env.AVALANCHE_PREVIEW) {
      await page
        .locator('#avalanche-card')
        .evaluate((card, label) => card.insertAdjacentHTML('afterbegin', label), sampleLabel);
      await page.screenshot({ path: `.tmp/avalanche-link-${lang}-${linkWidth}.png` });
    }
    await reachExpiry(false);
    assert.equal(await page.locator('.jan table').count(), 0);
    assert.ok(await page.locator('#jan-expired').isVisible());

    await page.setViewportSize({ width: 1140, height: 900 });
    await page.clock.setSystemTime(now);
    await page.goto(origin + '/host?lang=' + lang);
    const frame = page.frameLocator('iframe');
    const iframe = page.locator('iframe');
    assert.equal(await frame.locator('tbody').innerText(), values);
    const englishNames = frame.locator('th .jan-band [lang="en"]');
    assert.deepEqual(await englishNames.allInnerTexts(), lang === 'ja' ? ['Alpine', 'Treeline', 'Below Treeline'] : []);
    if (lang === 'ja') {
      assert.ok(
        await englishNames.evaluateAll((els) =>
          els.every((englishName) => {
            const style = getComputedStyle(englishName);
            const band = englishName.parentElement!;
            const firstLine = parseFloat(getComputedStyle(band).lineHeight);
            const rect = englishName.getBoundingClientRect();
            return (
              style.borderTopStyle === 'none' &&
              style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
              Math.abs(rect.top - band.getBoundingClientRect().top - firstLine) < 1 &&
              rect.left === band.getBoundingClientRect().left
            );
          }),
        ),
      );
    }
    assert.equal(await frame.locator('html').getAttribute('lang'), lang);
    assert.equal(await frame.locator('footer a').getAttribute('href'), origin + path + '?region=demo');
    const body = frame.locator('body');
    if (preview) {
      await body.evaluate((el, label) => el.insertAdjacentHTML('afterbegin', label), sampleLabel);
      const height = await body.evaluate((el) => el.offsetHeight);
      await iframe.evaluate((el, height) => {
        el.style.height = height + 'px';
      }, height);
      await iframe.screenshot({ path: '.tmp/avalanche-mcp-' + lang + '.png' });
    }
    await iframe.evaluate((el) => {
      el.style.width = '340px';
    });
    assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth));
    if (lang === 'ja') {
      const heights = await frame
        .locator('.jan tbody tr')
        .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
      assert.ok(Math.max(...heights) - Math.min(...heights) < 1);
    }
    await frame.locator('.jan-more').click();
    await page.locator('output:not(:empty)').waitFor();
    assert.equal(await page.locator('output').textContent(), 'https://nadare.jp/example/' + lang);
    await reachExpiry(true);
    assert.equal(await frame.locator('.jan table').count(), 0);
    assert.ok(await frame.locator('footer a').isVisible());
    await page.close();
  }
});
