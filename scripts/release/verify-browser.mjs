import { join } from 'node:path';
import { chromium } from 'playwright-core';

export function isCloudflareBeacon(url, method, resourceType) {
  return (
    method === 'GET' &&
    resourceType === 'script' &&
    /^https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/v[0-9a-f]+$/.test(url.href)
  );
}

export function blockedRequestDetails(origin, pageUrl, url, method, resourceType) {
  const sameOrigin = url.origin === origin;
  if (sameOrigin && method === 'GET') return null;
  const http = url.protocol === 'http:' || url.protocol === 'https:';
  const page = new URL(pageUrl);
  return {
    pagePath: page.origin === origin ? page.pathname : null,
    method,
    resourceType,
    sameOrigin,
    protocol: url.protocol,
    host: url.hostname === new URL(origin).hostname ? '<staging-host>' : url.host || null,
    // A non-HTTP pathname can contain inline data or an entire nested URL.
    path: http ? url.pathname : null,
  };
}

// Fetch real responses through the same origin/redirect guard as the HTTP and SDK checks.
// Access credentials and cookies never enter Chrome's network stack or its artifacts.
async function inspectPage(ctx, name, options, inspect) {
  if (!ctx.shared.browser?.isConnected()) {
    const browser = await chromium
      .launch({ channel: 'chrome', args: ['--enable-features=WebMCP'], timeout: 30_000 })
      .catch((error) => {
        ctx.blocked('Could not launch installed Google Chrome (' + error.name + ').');
      });
    if (ctx.signal.aborted) {
      await browser.close();
      ctx.signal.throwIfAborted();
    }
    ctx.shared.browser = browser;
    const abort = () => void browser.close().catch(() => {});
    ctx.signal.addEventListener('abort', abort, { once: true });
    ctx.onClose(async () => {
      ctx.signal.removeEventListener('abort', abort);
      await browser.close();
    });
  }
  const failures = [];
  const blockedBeacons = new WeakSet();
  const loaded = new Set();
  let context;
  let page;
  let transportError;
  try {
    ctx.signal.throwIfAborted();
    context = await ctx.shared.browser.newContext({ ...options, serviceWorkers: 'block' });
    context.setDefaultTimeout(10_000);
    context.setDefaultNavigationTimeout(25_000);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ctx.origin });
    async function serve(route) {
      const request = route.request();
      const url = new URL(request.url());
      const blocked = blockedRequestDetails(
        ctx.origin,
        page?.url() ?? 'about:blank',
        url,
        request.method(),
        request.resourceType(),
      );
      if (blocked) {
        if (isCloudflareBeacon(url, request.method(), request.resourceType())) {
          blockedBeacons.add(request);
          ctx.evidence(name + ' blocked Cloudflare beacon', blocked);
        } else {
          failures.push(blocked);
        }
        await route.abort().catch(() => {});
        return;
      }
      try {
        const headers = { accept: request.headers().accept ?? '*/*' };
        const response = await ctx.request(url, { headers }).catch((error) => {
          transportError ??= error;
          throw error;
        });
        if (response.status !== 200) {
          failures.push(`${url.pathname} returned HTTP ${response.status}`);
          await response.body?.cancel();
          return await route.abort();
        }
        const browserHeaders = new Headers(response.headers);
        // Fetch already decoded the body. Access may have set cookies for its own client.
        for (const key of ['content-encoding', 'content-length', 'transfer-encoding', 'set-cookie']) {
          browserHeaders.delete(key);
        }
        const body = Buffer.from(await response.arrayBuffer());
        await route.fulfill({ headers: Object.fromEntries(browserHeaders), body, status: response.status });
        loaded.add(url.pathname);
      } catch (error) {
        failures.push(`${url.pathname}: ${error.name}`);
        await route.abort().catch(() => {});
      }
    }
    // Browser redirects and asset bursts all pass through this same bounded queue.
    const pending = new Set();
    await context.route('**/*', async (route) => {
      while (pending.size >= 4) await Promise.race(pending);
      const task = serve(route);
      pending.add(task);
      try {
        await task;
      } finally {
        pending.delete(task);
      }
    });
    page = await context.newPage();
    page.on('pageerror', (error) => failures.push(error.name + ': ' + error.message));
    page.on('requestfailed', (request) => {
      if (blockedBeacons.has(request)) return;
      // An intentional page navigation can cancel an outstanding image or preload.
      const error = request.failure()?.errorText;
      if (error !== 'net::ERR_ABORTED') failures.push(request.resourceType() + ': ' + error);
    });
    await inspect(page, loaded);
    // Include any asset failures that complete after the final navigation.
    await page.waitForLoadState('networkidle');
    if (transportError) throw transportError;
    ctx.check(name + ' browser and resource errors', [], failures);
  } catch (error) {
    ctx.evidence(name + ' browser and resource errors', failures);
    // Only photograph Powdercrawl UI. A preview URL can reveal the same account as the main hostname.
    if (
      page &&
      (await page
        .locator('.site-header')
        .count()
        .catch(() => 0)) === 1
    ) {
      const file = name + '.png';
      try {
        const accountDomain = new URL(ctx.origin).hostname.split('.').slice(1).join('.');
        await page.screenshot({
          path: join(ctx.outputDir, file),
          mask: [page.getByText(accountDomain, { exact: false }), page.locator('input, textarea')],
          timeout: 3000,
        });
        ctx.evidence(name + ' screenshot', file);
      } catch {
        ctx.evidence(name + ' screenshot', 'Page closed before capture');
      }
    }
    throw transportError ?? error;
  } finally {
    await context?.close();
  }
}

async function checkCopy(ctx, page, label, button, prompt) {
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await button.click();
  await button.locator('[data-copy-done]').waitFor();
  ctx.check(
    label + ' clipboard equals displayed prompt',
    prompt,
    await page.evaluate(() => navigator.clipboard.readText()),
  );
}

export async function verifyHome(ctx) {
  for (const lang of ['ja', 'en']) {
    const ja = lang === 'ja';
    const options = { viewport: ja ? { width: 375, height: 800 } : { width: 1280, height: 720 }, hasTouch: ja };
    const label = 'F1-' + lang + '-' + options.viewport.width;
    const prefix = ja ? '' : '/en';
    await inspectPage(ctx, label, options, async (page, loaded) => {
      await page.goto(ctx.origin + (prefix || '/'));
      ctx.check(label + ' document language', lang, await page.locator('html').getAttribute('lang'));
      const headline = page.getByRole('heading', { level: 1, name: /Find your next powder day/ });
      const search = page.getByRole('combobox');
      const connect = page.getByRole('button', {
        name: ja ? 'Powdercrawl に接続' : 'Connect Powdercrawl',
        exact: true,
      });
      for (const [field, element] of [
        ['heading', headline],
        ['search', search],
        ['connect', connect],
      ]) {
        ctx.check(label + ' visible ' + field, true, await element.isVisible());
      }
      const brokenStyles = await page
        .locator('link[rel="stylesheet"]')
        .evaluateAll((links) =>
          links.filter((link) => !link.sheet?.cssRules.length).map((link) => new URL(link.href).pathname),
        );
      ctx.check(label + ' linked stylesheets parsed', [], brokenStyles);
      const logos = await page
        .locator('#connect-logos img')
        .evaluateAll((images) =>
          images.map((img) => ({ name: img.alt, loaded: img.complete && img.naturalWidth > 0 })),
        );
      ctx.check(
        label + ' connect logos rendered',
        ['OpenAI', 'Claude', 'Muse'].map((name) => ({ name, loaded: true })),
        logos,
      );
      const skill = ctx.origin + '/agent-onboarding/SKILL.md';
      const instruction = ja
        ? '次の手順書を読み、記載の手順に従ってください。'
        : 'Read the guide below and follow its instructions.';
      const expected = instruction + '\n' + skill;
      const snippet = page.locator('#getting-started-prompt');
      ctx.check(label + ' Getting Started prompt visible', true, await snippet.isVisible());
      const prompt = await snippet.textContent();
      ctx.check(label + ' localized onboarding prompt', expected, prompt);
      await checkCopy(ctx, page, label + ' Getting Started', page.locator('#copy-prompt'), prompt);
      await connect.click();
      const menu = page.locator('#connect-options');
      ctx.check(label + ' menu open', true, await menu.isVisible());
      const configured = Object.entries({
        ChatGPT: ctx.env.CHATGPT_URL,
        Claude: ctx.env.CLAUDE_URL,
        Muse: ja ? ctx.env.MUSE_URL_JA : ctx.env.MUSE_URL_EN,
      }).filter(([, href]) => href?.trim());
      const links = await menu
        .getByRole('link')
        .evaluateAll((items) => items.map((a) => [a.textContent, a.getAttribute('href')]));
      ctx.check(
        label + ' connect destinations',
        configured.map(([client, href]) => [client, href.trim()]),
        links,
      );
      ctx.check(
        label + ' menu prompt matches Getting Started',
        prompt,
        await page.locator('#agent-prompt').inputValue(),
      );
      await checkCopy(ctx, page, label + ' menu', page.locator('#agent-setup'), prompt);
      await page.keyboard.press('Escape');
      const term = ja ? '白馬' : 'Hakuba';
      if (ja) {
        const result = await page.webmcp.callTool('search_station_directory', { q: term });
        const response = await ctx.request('/stations.md?' + new URLSearchParams({ q: term }));
        ctx.check('F1 WebMCP station directory HTTP status', 200, response.status);
        const markdown = await response.text();
        ctx.check('F1 directory links to Hakuba', true, markdown.includes('](' + ctx.origin + '/stations/48141)'));
        ctx.check('F1 WebMCP returns the full station directory Markdown', true, result === markdown);
      }
      await search.fill(term);
      const option = page
        .getByRole('option', { name: ja ? /白馬/ : /Hakuba/ })
        .and(page.locator(`[href="${prefix}/stations/48141"]`));
      await option.waitFor();
      const assets = [
        '/site-header.css',
        '/home.css',
        '/connect.css',
        '/connect.js',
        '/home-search.js',
        '/home-scene.js',
        '/pagefind/pagefind.js',
        '/clients/openai.svg',
      ];
      ctx.check(
        label + ' required assets loaded',
        [],
        assets.filter((path) => !loaded.has(path)),
      );
      ctx.check(
        label + ' Pagefind index loaded',
        true,
        [...loaded].some((path) => path.startsWith('/pagefind/index/')),
      );
      if (ja) await option.tap({ timeout: 25_000 });
      else await option.click({ timeout: 25_000 });
      await page.waitForURL(ctx.origin + prefix + '/stations/48141');
      ctx.check(
        label + ' opened station heading',
        true,
        await page.getByRole('heading', { level: 1, name: new RegExp(term) }).isVisible(),
      );
    });
  }
}

export async function verifyNavigation(ctx) {
  await inspectPage(ctx, 'F2-navigation', { viewport: { width: 1280, height: 720 } }, async (page) => {
    const station = '/stations/48141';
    await page.goto(ctx.origin + station);
    const table = page.getByRole('table', { name: '積雪深と降雪量', exact: true });
    const cell = (label) =>
      table
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name: label, exact: true }) })
        .getByRole('cell')
        .first();
    ctx.check(
      'F2 station number',
      '48141',
      await page
        .locator('dt')
        .filter({ hasText: /^観測所番号$/ })
        .locator('+ dd')
        .textContent(),
    );
    ctx.check('F2 displayed metric', '積雪深', await table.getByRole('columnheader').nth(1).textContent());
    const depth = await cell('値').textContent();
    const quality = await cell('品質').textContent();
    const observedAt = await cell('観測時刻')
      .locator('time')
      .evaluateAll((times) => times.map((time) => time.dateTime));
    ctx.evidence('F2 displayed snow depth', { stationId: '48141', metric: 'snowDepth', depth, quality, observedAt });
    const noReading = ['積雪なし', '欠測', '季節休止', '観測対象外'].includes(depth);
    ctx.check(
      'F2 snow depth has a cm value or documented state',
      true,
      /^\d+(?:\.\d+)?\s+cm$/.test(depth) || noReading,
    );
    if (!noReading || depth === '積雪なし')
      ctx.check('F2 displayed observation time', true, Number.isFinite(Date.parse(observedAt[0])));
    else ctx.check('F2 unavailable depth has no invented observation time', [], observedAt);
    const navigate = async (link, path, heading) => {
      await link.click({ timeout: 25_000 });
      await page.waitForURL(ctx.origin + path);
      ctx.check(
        'F2 visible heading at ' + path,
        true,
        await page.getByRole('heading', { level: 1, name: heading }).isVisible(),
      );
    };
    await navigate(
      page.locator('.data-views').getByRole('link', { name: '1時間ごと' }),
      station + '/hourly',
      /白馬（長野県）の毎時観測値/,
    );
    await navigate(
      page.locator('.data-views').getByRole('link', { name: '日ごと' }),
      station + '/daily',
      /白馬（長野県）の日別観測値/,
    );
    await navigate(
      page.locator('header a[hreflang="en"]:visible'),
      '/en' + station + '/daily',
      /Hakuba, Nagano – daily observations/,
    );
  });
}
