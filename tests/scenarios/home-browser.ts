import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Locator, type Page } from 'playwright-core';
import { createWebApp } from '../../apps/worker/src/web';

const origin = 'https://powder.example';
const app = createWebApp();
const assets = new URL('../../apps/worker/public/', import.meta.url);
const skillUrl = 'https://powdercrawl.com/agent-onboarding/SKILL.md';
const musePrompts = {
  ja: `${skillUrl} を読み、記載の手順に従ってください。`,
  en: `Read and follow ${skillUrl}`,
};
const agentUrls = {
  CHATGPT_URL: 'https://chatgpt.example/apps/powdercrawl',
  CLAUDE_URL: 'https://claude.example/connectors/powdercrawl',
  MUSE_URL_JA: 'https://muse.ai/?prompt=' + encodeURIComponent(musePrompts.ja) + '&source=powdercrawl',
  MUSE_URL_EN: 'https://muse.ai/?prompt=' + encodeURIComponent(musePrompts.en) + '&source=powdercrawl',
};
let browser: Browser;

before(async () => {
  browser = await chromium.launch({ channel: 'chrome' });
});
after(async () => {
  await browser?.close();
});

async function serveHome(page: Page, siteOrigin = origin) {
  await page.route('https://status.powdercrawl.com/index.json', (route) => route.abort());
  await page.route(siteOrigin + '/**', async (route) => {
    const url = new URL(route.request().url());
    if (['/', '/en', '/docs', '/en/docs'].includes(url.pathname)) {
      const response = await app.request(
        url.href,
        {},
        { DB: {}, AVALANCHE_WEB_ENABLED: 'true', FORECAST_ENABLED: 'true', ...agentUrls },
      );
      assert.equal(response.status, 200);
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: await response.text() });
    }
    if (
      route.request().isNavigationRequest() &&
      /^\/(en\/)?(stations(?:\/\d{5})?|observations\/nearby-snow)$/.test(url.pathname)
    ) {
      return route.fulfill({ contentType: 'text/html', body: '<title>Search results</title>' });
    }
    return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), assets)) });
  });
}

// Chat playback stays suspended until IntersectionObserver reports the demo on screen. That report waits
// for a rendered frame, which the fake clock does not drive, so advance the clock only while it plays.
async function runChatFor(page: Page, ms: number) {
  await page.locator('[data-chat-demo]:not([data-chat-suspended])').waitFor({ timeout: 10_000 });
  await page.clock.runFor(ms);
}

const setupLabels = {
  ja: 'AI エージェントで接続',
  en: 'Connect with your AI agent',
};

function expectedAgentPrompt(lang: 'ja' | 'en', siteOrigin: string) {
  const instruction =
    lang === 'ja'
      ? '次の手順書を読み、記載の手順に従ってください。'
      : 'Read the guide below and follow its instructions.';
  return `${instruction}\n${siteOrigin}/agent-onboarding/SKILL.md`;
}

test('the Japanese hero wraps after 滑りたい場所が when the first two phrases fit', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const [openingTop, metricsTop, endingTop] = await page.locator('.hero-description').evaluate((copy) => {
    const phrases = Array.from(copy.querySelectorAll('span'));
    const [opening, metrics] = phrases;
    const firstLineWidth = opening.getBoundingClientRect().width + metrics.getBoundingClientRect().width;
    copy.style.inlineSize = Math.ceil(firstLineWidth) + 'px';
    return phrases.map((phrase) => phrase.getBoundingClientRect().top);
  });
  assert.equal(metricsTop, openingTop);
  assert.ok(endingTop > metricsTop);
});

test('both Japanese prompt instructions wrap between steps when only one fits', async (t) => {
  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, javaScriptEnabled: false });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  await page.getByRole('button', { name: 'Powdercrawl に接続', exact: true }).click();
  await page.getByRole('button', { name: setupLabels.ja, exact: true }).click();

  for (const paragraph of [page.locator('.getting-started p').first(), page.locator('#agent-instructions p')]) {
    const layout = await paragraph.evaluate((element) => {
      const [copy, paste] = element.children;
      element.style.inlineSize = 'max-content';
      const copyBox = copy.getBoundingClientRect();
      const pasteBox = paste.getBoundingClientRect();
      element.style.inlineSize = Math.ceil(Math.max(copyBox.width, pasteBox.width)) + 'px';
      return {
        fitsOnOneLine: copyBox.top === pasteBox.top,
        wrapsAfter:
          paste.getBoundingClientRect().top >= copy.getBoundingClientRect().bottom - 1 ? copy.textContent : null,
      };
    });
    assert.deepEqual(layout, { fitsOnOneLine: true, wrapsAfter: '次のプロンプトをコピーして、' });
  }
});

test('GETTING STARTED copies the displayed prompt for the AI agent', async (t) => {
  const siteOrigin = 'https://powdercrawl.com';
  const expected = expectedAgentPrompt('ja', siteOrigin);
  const page = await browser.newPage({
    viewport: { width: 320, height: 568 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  t.after(() => page.close());
  await serveHome(page, siteOrigin);
  await page.goto(siteOrigin);
  const section = page.getByRole('region', {
    name: 'GETTING STARTED Find fresh snow with your AI agent.',
    exact: true,
  });
  assert.equal(await section.locator('code').innerText(), expected);
  const button = section.getByRole('button', { name: 'コピー', exact: true });
  await button.waitFor();
  const textBox = await section.locator('pre').boundingBox();
  const buttonBox = await button.boundingBox();
  assert.ok(textBox && buttonBox);
  assert.ok(textBox.x + textBox.width <= buttonBox.x, 'the button sits beside the prompt on mobile');
  assert.ok(
    Math.abs(textBox.y + textBox.height / 2 - (buttonBox.y + buttonBox.height / 2)) <= 1,
    'the button is vertically centered alongside the wrapped text',
  );
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await button.click();
  await page.waitForFunction(async (prompt) => (await navigator.clipboard.readText()) === prompt, expected);
});

test('the usage guide copies the home page prompt and opens each AI client from a card', async (t) => {
  const siteOrigin = 'https://powdercrawl.com';
  const expected = expectedAgentPrompt('ja', siteOrigin);
  const page = await browser.newPage({
    viewport: { width: 320, height: 568 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  t.after(() => page.close());
  await serveHome(page, siteOrigin);
  await page.goto(siteOrigin + '/docs');
  const snippet = page.locator('.prompt-snippet');
  assert.deepEqual(await snippet.locator('code').allInnerTexts(), [expected]);
  const button = snippet.getByRole('button', { name: 'コピー', exact: true });
  await button.waitFor();
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await button.click();
  await page.waitForFunction(async (text) => (await navigator.clipboard.readText()) === text, expected);

  const cards = page.locator('.client-cards a');
  assert.deepEqual(
    await cards.evaluateAll((links) => links.map((link) => [link.getAttribute('href'), link.getAttribute('target')])),
    [agentUrls.CHATGPT_URL, agentUrls.CLAUDE_URL, agentUrls.MUSE_URL_JA].map((href) => [href, '_blank']),
  );
  const offsets = await page.locator('.client-logo').evaluateAll((boxes) =>
    boxes.map((box) => {
      const outer = box.getBoundingClientRect();
      const logo = box.querySelector('img')!.getBoundingClientRect();
      const dx = outer.x + outer.width / 2 - (logo.x + logo.width / 2);
      const dy = outer.y + outer.height / 2 - (logo.y + logo.height / 2);
      return Math.round(Math.abs(dx) + Math.abs(dy));
    }),
  );
  assert.deepEqual(offsets, [0, 0, 0]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll');
});

test('the usage guide prompt card spans its column with the same copy button as GETTING STARTED', async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await serveHome(page);
  const buttonStyle = () =>
    page
      .locator('.prompt-copy')
      .first()
      .evaluate((button) => {
        const style = getComputedStyle(button);
        const { width, height } = button.getBoundingClientRect();
        return {
          width,
          height,
          padding: style.padding,
          border: style.border,
          borderRadius: style.borderRadius,
          background: style.backgroundColor,
          color: style.color,
        };
      });
  await page.goto(origin);
  await page.locator('.prompt-copy').waitFor();
  const home = await buttonStyle();
  await page.goto(origin + '/docs');
  await page.locator('.prompt-copy').first().waitFor();
  assert.deepEqual(await buttonStyle(), home);
  const widths = await page
    .locator('.prompt-snippet')
    .evaluateAll((cards) =>
      cards.map((card) => card.getBoundingClientRect().width - card.parentElement!.getBoundingClientRect().width),
    );
  assert.deepEqual(widths, [0], 'the prompt card fills its section');
  // An underline set on the link draws under all of its text, so check the link itself while hovered.
  const card = page.locator('.client-card').first();
  await card.hover();
  assert.equal(await card.evaluate((link) => getComputedStyle(link).textDecorationLine), 'none');
});

for (const { reducedMotion, behavior, animation } of [
  { reducedMotion: 'no-preference', behavior: 'drift by default', animation: 'isotherm-drift' },
  { reducedMotion: 'reduce', behavior: 'stay still with reduced motion', animation: 'none' },
] as const) {
  test(`GETTING STARTED isotherms ${behavior}`, async (t) => {
    const page = await browser.newPage({ reducedMotion });
    t.after(() => page.close());
    await serveHome(page);
    await page.goto(origin);
    const layers = await page
      .locator('.getting-started')
      .evaluate((section) => ['::before', '::after'].map((layer) => getComputedStyle(section, layer).animationName));
    assert.deepEqual(layers, [animation, animation]);
  });
}

// Safari reads a query inside an SVG image from the device, so the page itself chooses the tiles.
test('GETTING STARTED isotherms follow the site theme over the device setting', async (t) => {
  const page = await browser.newPage({ colorScheme: 'dark' });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const tiles = () =>
    page
      .locator('.getting-started')
      .evaluate((section) =>
        ['::before', '::after'].map(
          (layer) => getComputedStyle(section, layer).backgroundImage.match(/\/[\w-]+\.svg/)?.[0],
        ),
      );
  const dark = ['/isotherms-far-dark.svg', '/isotherms-near-dark.svg'];
  const light = ['/isotherms-far.svg', '/isotherms-near.svg'];
  assert.deepEqual(await tiles(), dark);
  await page.getByRole('button', { name: 'ライトモード' }).click();
  assert.deepEqual(await tiles(), light);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('button', { name: 'ダークモード' }).click();
  assert.deepEqual(await tiles(), dark);
  await page.getByRole('button', { name: 'システム設定に従う' }).click();
  assert.deepEqual(await tiles(), light);
});

for (const { reducedMotion, behavior, falling } of [
  { reducedMotion: 'no-preference', behavior: 'moves by default', falling: true },
  { reducedMotion: 'reduce', behavior: 'stays still with reduced motion', falling: false },
] as const) {
  test(`the headline stays still and snow on the mountains ${behavior}`, async (t) => {
    const page = await browser.newPage({ reducedMotion });
    t.after(() => page.close());
    await serveHome(page);
    await page.goto(origin);
    const name = await page.locator('.headline-line em').evaluate((element) => getComputedStyle(element).animationName);
    assert.equal(name, 'none');

    const scene = page.locator('.hero-scene.is-drawn');
    await scene.waitFor();
    await page.addStyleTag({ content: '.hero-copy, .hero-actions { visibility: hidden }' });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.hero-scene')!).opacity === '1');
    const before = await scene.screenshot();
    await page.waitForTimeout(500);
    assert.equal(!before.equals(await scene.screenshot()), falling);

    await page.addStyleTag({ content: '.hero-scene canvas { visibility: hidden }' });
    const sky = await scene.screenshot();
    const changed = await page.evaluate(
      async (shots) => {
        const [scene, sky] = await Promise.all(
          shots.map(async (png) => {
            const image = new Image();
            image.src = `data:image/png;base64,${png}`;
            await image.decode();
            const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
            context.drawImage(image, 0, 0);
            return context.getImageData(0, 0, image.width, image.height).data;
          }),
        );
        let count = 0;
        for (let i = 0; i < scene.length; i += 4) if (Math.abs(scene[i] - sky[i]) > 6) count++;
        return count / (scene.length / 4);
      },
      [before, sky].map((shot) => shot.toString('base64')),
    );
    assert.ok(changed > 0.2, `the land covers ${(changed * 100).toFixed(1)}% of the scene`);
  });
}

test('the snowflake follows the theme and moves only when motion is allowed', async (t) => {
  const page = await browser.newPage({
    colorScheme: 'light',
    reducedMotion: 'reduce',
    viewport: { width: 320, height: 568 },
  });
  t.after(() => page.close());
  await page.clock.install();
  await serveHome(page);
  await page.goto(origin);
  const crystal = page.locator('.home-snowflake canvas');
  const frame = () => crystal.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  const waitForRedraw = (previous: string) =>
    page.waitForFunction(
      (image) => document.querySelector<HTMLCanvasElement>('.home-snowflake canvas')!.toDataURL() !== image,
      previous,
      { timeout: 5000 },
    );
  const blank = await frame();
  await crystal.scrollIntoViewIfNeeded();
  await waitForRedraw(blank);
  const light = await frame();
  await page.emulateMedia({ colorScheme: 'dark' });
  await waitForRedraw(light);
  const dark = await frame();
  await page.clock.runFor(500);
  assert.ok(dark !== blank && dark === (await frame()), 'the dark snowflake stays visible and still');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await waitForRedraw(dark);
});

test('connect button logos have equal visible widths and spacing on mobile', async (t) => {
  const page = await browser.newPage({ viewport: { width: 320, height: 568 } });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const logos = await page.locator('#connect-logos img').evaluateAll(async (images) =>
    Promise.all(
      images.map(async (image) => {
        const logo = image as HTMLImageElement;
        await logo.decode();
        const box = logo.getBoundingClientRect();
        const style = getComputedStyle(logo);
        const canvas = document.createElement('canvas');
        canvas.width = logo.naturalWidth;
        canvas.height = logo.naturalHeight;
        const context = canvas.getContext('2d')!;
        context.drawImage(logo, 0, 0);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let firstColumn = canvas.width;
        let endColumn = 0;
        for (let y = 0; y < canvas.height; y++) {
          for (let x = 0; x < canvas.width; x++) {
            if (pixels[(y * canvas.width + x) * 4 + 3] < 128) continue;
            firstColumn = Math.min(firstColumn, x);
            endColumn = Math.max(endColumn, x + 1);
          }
        }
        const scale = box.width / canvas.width;
        return {
          name: logo.alt,
          left: box.left,
          right: box.right,
          height: box.height,
          markLeft: box.left + firstColumn * scale,
          markRight: box.left + endColumn * scale,
          proportionalHeight: (box.width * logo.naturalHeight) / logo.naturalWidth,
          radius: style.borderRadius,
          filter: style.filter,
        };
      }),
    ),
  );
  for (const [index, logo] of logos.entries()) {
    assert.ok(Math.abs(logo.height - logo.proportionalHeight) < 1, logo.name);
    assert.equal(logo.radius, '0px', logo.name);
    assert.equal(logo.filter, 'none', logo.name);
    if (index > 0) assert.ok(logo.left >= logos[index - 1].right, logo.name);
  }
  const widths = logos.map((logo) => logo.markRight - logo.markLeft);
  assert.ok(Math.min(...widths) > 0 && Math.max(...widths) - Math.min(...widths) <= 1, `visible widths: ${widths}`);
  const gaps = logos.slice(1).map((logo, index) => logo.markLeft - logos[index].markRight);
  assert.equal(gaps.length, 2);
  assert.ok(Math.min(...gaps) > 0 && Math.abs(gaps[0] - gaps[1]) <= 1, `visible gaps: ${gaps}`);
  const trigger = await page.locator('.connect-trigger').boundingBox();
  assert.ok(trigger && trigger.x >= 0 && trigger.x + trigger.width <= 320);
  // The logos are unaltered, so the black OpenAI mark needs a light button behind it.
  const background = await page
    .locator('.connect-trigger')
    .evaluate((button) => getComputedStyle(button).backgroundColor);
  const channels = background.match(/\d+/g)?.slice(0, 3).map(Number);
  assert.ok(channels?.length === 3 && channels.every((channel) => channel >= 230), `button background: ${background}`);
});

test('the connect button keeps its desktop insets on phones', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const insets = () =>
    page.locator('.connect-trigger').evaluate((button) => {
      const box = button.getBoundingClientRect();
      const logos = button.querySelector('#connect-logos')!.getBoundingClientRect();
      const arrow = button.querySelector('.icon')!.getBoundingClientRect();
      return [logos.left - box.left, box.right - arrow.right];
    });
  const desktop = await insets();
  for (const width of [393, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const mobile = await insets();
    assert.ok(
      mobile.every((value, i) => Math.abs(value - desktop[i]) < 1),
      `at ${width}px the insets are ${mobile}, compared with ${desktop} on desktop`,
    );
  }
});

for (const { siteOrigin, path, viewport, connectLabel, lang } of [
  {
    siteOrigin: 'https://powdercrawl.com',
    path: '/',
    viewport: { width: 375, height: 800 },
    connectLabel: 'Powdercrawl に接続',
    lang: 'ja',
  },
  {
    siteOrigin: origin,
    path: '/en?source=agent#setup',
    viewport: { width: 1280, height: 720 },
    connectLabel: 'Connect Powdercrawl',
    lang: 'en',
  },
] as const) {
  const setupLabel = setupLabels[lang];
  test(`the connection menu copies the AI agent prompt for ${siteOrigin}${path}`, async (t) => {
    const page = await browser.newPage({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
    t.after(() => page.close());
    await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') });
    await serveHome(page, siteOrigin);
    await page.goto(siteOrigin + path);
    assert.equal(await page.getByRole('button', { name: setupLabel, exact: true }).count(), 0);
    const connectButton = page.getByRole('button', { name: connectLabel, exact: true });
    await connectButton.click();
    const triggerBox = await connectButton.boundingBox();
    const menu = page.locator('#connect-options');
    const menuBox = await menu.boundingBox();
    assert.ok(triggerBox && menuBox);
    assert.ok(
      Math.abs(triggerBox.x - menuBox.x) < 1 && Math.abs(triggerBox.width - menuBox.width) < 1,
      'the dropdown aligns with the connect button',
    );
    const museUrl = lang === 'ja' ? agentUrls.MUSE_URL_JA : agentUrls.MUSE_URL_EN;
    const links = menu.getByRole('link');
    assert.deepEqual(await links.allInnerTexts(), ['ChatGPT', 'Claude', 'Muse']);
    assert.deepEqual(await links.evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute('href'))), [
      agentUrls.CHATGPT_URL,
      agentUrls.CLAUDE_URL,
      museUrl,
    ]);
    const museHref = await menu.getByRole('link', { name: 'Muse', exact: true }).getAttribute('href');
    assert.equal(new URL(museHref!).searchParams.get('prompt'), musePrompts[lang]);
    assert.deepEqual(await menu.getByRole('button').allInnerTexts(), [setupLabel]);
    const setup = menu.locator(':scope > li:last-child').getByRole('button', { name: setupLabel, exact: true });
    assert.equal(await setup.getAttribute('lang'), lang);
    const visibleFraction = await setup.evaluate(
      (button) =>
        new Promise<number>((resolve) => {
          const observer = new IntersectionObserver(([entry]) => {
            observer.disconnect();
            resolve(entry.intersectionRatio);
          });
          observer.observe(button);
        }),
    );
    assert.equal(visibleFraction, 1, 'the full setup action is visible when the menu opens');
    await page.clock.pauseAt(new Date('2026-01-01T10:01:00Z'));
    await setup.click();
    const copiedLabel = { ja: 'プロンプトをコピーしました', en: 'Prompt copied' }[lang];
    const copied = menu.getByRole('button', { name: copiedLabel, exact: true });
    await copied.waitFor();
    assert.ok(
      await copied
        .getByText(copiedLabel, { exact: true })
        .evaluate((label, lang) => label.matches(`:lang(${lang})`), lang),
    );
    assert.ok(await page.locator('#agent-instructions').isHidden());
    const expected = expectedAgentPrompt(lang, siteOrigin);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
    await page.clock.fastForward(2000);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await copied.click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
    await page.clock.fastForward(2999);
    assert.ok(await copied.isVisible());
    await page.clock.fastForward(1);
    assert.ok(await setup.isVisible());
  });
}

test('without JavaScript a keyboard user can open Muse in a new tab', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 568 } });
  t.after(() => page.close());
  await serveHome(page);
  await page
    .context()
    .route('https://muse.ai/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Muse</title>' }));
  await page.goto(origin);
  await page.getByRole('button', { name: 'Powdercrawl に接続', exact: true }).press('Enter');
  const muse = page.getByRole('link', { name: 'Muse', exact: true });
  const [popup] = await Promise.all([page.waitForEvent('popup'), muse.press('Enter')]);
  await popup.waitForURL(agentUrls.MUSE_URL_JA);
  assert.equal(page.url(), origin + '/');
});

for (const mode of ['clipboard write rejected', 'JavaScript disabled']) {
  test(`the connection menu shows the prompt for manual copying with ${mode}`, async (t) => {
    const page = await browser.newPage({ javaScriptEnabled: mode !== 'JavaScript disabled' });
    t.after(() => page.close());
    if (mode === 'clipboard write rejected') {
      await page.addInitScript(() => {
        navigator.clipboard.writeText = async () => {
          throw new DOMException('Denied', 'NotAllowedError');
        };
      });
    }
    await serveHome(page);
    for (const [lang, path, connect, promptName] of [
      ['ja', '/', 'Powdercrawl に接続', 'AI エージェント接続用のプロンプト'],
      ['en', '/en', 'Connect Powdercrawl', 'AI agent connection prompt'],
    ] as const) {
      await page.goto(origin + path);
      await page.getByRole('button', { name: connect, exact: true }).click();
      const setup = page.getByRole('button', { name: setupLabels[lang], exact: true });
      await setup.click();
      const prompt = page.getByRole('textbox', { name: promptName, exact: true });
      await prompt.waitFor();
      assert.ok(await setup.isVisible());
      assert.equal(await prompt.inputValue(), expectedAgentPrompt(lang, origin));
    }
  });
}

for (const [path, language, placeholder, first, second] of [
  ['/', 'Japanese', '観測所名・地名で検索', '白馬', '倶知安'],
  ['/en', 'English', 'Search by station name or place', 'Hakuba', 'Kutchan'],
]) {
  test(`the ${language} search field types out station names until it is focused`, async (t) => {
    const page = await browser.newPage({ reducedMotion: 'no-preference' });
    t.after(() => page.close());
    await serveHome(page);
    await page.goto(origin + path);
    const form = page.locator('#station-search');
    const query = page.locator('#station-query');
    const typing = page.locator('#station-search .query-typing');
    const typed = (name: string) =>
      page.waitForFunction(
        (text) => document.querySelector('#station-search .query-typing')?.textContent === text,
        name,
      );
    assert.equal(await query.getAttribute('placeholder'), placeholder);
    await form.scrollIntoViewIfNeeded();
    await typed(first);
    assert.equal(await form.getAttribute('data-typing'), '');
    assert.ok(await typing.isVisible());
    assert.equal(await typing.getAttribute('aria-hidden'), 'true');
    await typed(second);
    await query.focus();
    assert.equal(await form.getAttribute('data-typing'), null);
    assert.ok(await typing.isHidden());
    assert.notEqual(
      await query.evaluate((input) => getComputedStyle(input, '::placeholder').color),
      'rgba(0, 0, 0, 0)',
    );
    await query.blur();
    assert.equal(await form.getAttribute('data-typing'), '');
    await typed(first);
  });
}

test('with reduced motion the search field shows only its placeholder', async (t) => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const form = page.locator('#station-search');
  await form.scrollIntoViewIfNeeded();
  await page.locator('#station-query[role="combobox"]').waitFor();
  assert.equal(await page.locator('#station-query').getAttribute('placeholder'), '観測所名・地名で検索');
  assert.equal(await form.getAttribute('data-typing'), null);
  assert.ok(await page.locator('#station-search .query-typing').isHidden());
});

for (const javaScriptEnabled of [true, false]) {
  test(`switch between stations, mountains and ski resorts (JavaScript ${javaScriptEnabled ? 'on' : 'off'})`, async (t) => {
    const page = await browser.newPage({ javaScriptEnabled, viewport: { width: 320, height: 640 } });
    t.after(() => page.close());
    await serveHome(page);
    for (const [prefix, label, id, kind, placeholder, term] of [
      ['', '山', 'mountain', 'mountain', '山名で検索', '関山'],
      ['', 'スキー場', 'ski-resort', 'ski_resort', 'スキー場名で検索', '関温泉'],
      ['/en', 'Mountains', 'mountain', 'mountain', 'Search by mountain name', 'Yoteizan'],
      ['/en', 'Ski resorts', 'ski-resort', 'ski_resort', 'Ski resort name in Japanese', '苗場'],
    ]) {
      await page.goto(origin + prefix);
      const station = page.locator('#station-query');
      const place = page.locator('#' + id + '-query');
      const visible = page.locator('.search-box').getByRole('searchbox');
      assert.ok(await station.isVisible());
      assert.ok(await place.isHidden());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const widths = await page
        .locator('.search-target label')
        .evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().width));
      assert.ok(Math.max(...widths) - Math.min(...widths) < 0.5, 'equal target widths: ' + widths);
      if (javaScriptEnabled) {
        await station.fill(term);
        if (term === '関山') {
          await page.getByRole('option', { name: /関山/ }).waitFor();
          await station.press('ArrowDown');
        }
      }
      await page.getByRole('radio', { name: label, exact: true }).check();
      assert.ok(await station.isHidden());
      assert.equal(await visible.count(), 1);
      assert.equal(await visible.getAttribute('id'), id + '-query');
      assert.equal(await place.getAttribute('placeholder'), placeholder);
      assert.ok(await page.locator('#station-suggestions').isHidden());
      if (javaScriptEnabled) {
        assert.equal(await place.inputValue(), term);
        assert.equal(await station.getAttribute('aria-activedescendant'), null);
      } else {
        await place.fill(term);
      }
      const submit = page.getByRole('button', { name: prefix ? 'Search' : '検索', exact: true });
      if (kind === 'mountain') await place.press('Enter');
      else await submit.click();
      await page.waitForURL(origin + prefix + '/observations/nearby-snow?' + new URLSearchParams({ q: term, kind }));
    }
  });
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`the selected background moves to the chosen search target (motion: ${reducedMotion})`, async (t) => {
    const page = await browser.newPage({ reducedMotion, viewport: { width: 375, height: 667 } });
    t.after(() => page.close());
    await serveHome(page);
    await page.goto(origin + '/en');
    const animations = () =>
      page.locator('.search-target').evaluate((element) => {
        const moves = element
          .getAnimations({ subtree: true })
          .filter((animation) => (animation as CSSTransition).transitionProperty === 'transform');
        const count = moves.length;
        for (const move of moves) move.finish();
        return count;
      });
    for (const target of ['mountain', 'station', 'ski_resort']) {
      await page.evaluate((value) => {
        document.querySelector<HTMLInputElement>(`[name="target"][value="${value}"]`)!.click();
      }, target);
      if (reducedMotion === 'reduce') assert.equal(await animations(), 0);
      else await animations();
      const offset = await page.locator('.search-target').evaluate((element, value) => {
        const thumb = getComputedStyle(element, '::before');
        const x = Number.parseFloat(thumb.left) + new DOMMatrix(thumb.transform).e;
        const label = element.querySelector(`[value="${value}"]`)!.closest('label')!.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return [x - (label.left - box.left), Number.parseFloat(thumb.width) - label.width];
      }, target);
      for (const difference of offset) assert.ok(Math.abs(difference) < 0.5, target + ': ' + offset);
    }
    const duration = await page
      .locator('.search-target')
      .evaluate((element) => getComputedStyle(element, '::before').transitionDuration);
    assert.equal(duration, reducedMotion === 'reduce' ? '0s' : '0.2s');
  });
}

test('each search target types out its own examples', async (t) => {
  const page = await browser.newPage({ reducedMotion: 'no-preference' });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  for (const [label, id, example] of [
    ['山', 'mountain', '羊蹄山'],
    ['スキー場', 'ski-resort', 'ニセコ'],
  ]) {
    await page.getByRole('radio', { name: label, exact: true }).check();
    await page.waitForFunction(
      ([id, text]) => document.querySelector(`#${id}-search .query-typing`)?.textContent === text,
      [id, example],
    );
    assert.ok(await page.locator(`#${id}-search .query-typing`).isVisible());
  }
});

test('the Japanese search finds a station by municipality and opens the selected option', async (t) => {
  const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const query = page.locator('#station-query');
  await query.fill('妙高');
  const station = page.getByRole('option', { name: /関山/ });
  await station.waitFor();
  assert.match(await station.innerText(), /新潟県妙高市/);
  assert.match(await station.innerText(), /標高\d+ m/);
  assert.match(await station.innerText(), /積雪深・降雪量、降水量/);
  const options = await page.getByRole('option').all();
  for (const option of options) {
    await query.press('ArrowDown');
    if ((await option.getAttribute('href')) === (await station.getAttribute('href'))) break;
  }
  assert.equal(await station.getAttribute('aria-selected'), 'true');
  assert.equal(await query.getAttribute('aria-activedescendant'), await station.getAttribute('id'));
  await query.press('Enter');
  await page.waitForURL(origin + '/stations/54816');
});

test('the English search accepts readings, station numbers and romanized prefixes', async (t) => {
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 375, height: 667 } });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin + '/en');
  const query = page.locator('#station-query');
  const hakuba = page.getByRole('option', { name: /Hakuba/ });
  for (const term of ['はくば', '４８１４１', 'haku']) {
    await query.fill(term);
    await hakuba.waitFor();
    assert.match(await hakuba.innerText(), /白馬村, Nagano/);
    assert.match(await hakuba.innerText(), /Elevation \d+ m/);
    if (term !== 'haku') {
      await query.press('Escape');
      await hakuba.waitFor({ state: 'hidden' });
    }
  }
  await hakuba.tap();
  await page.waitForURL(origin + '/en/stations/48141');
});

test('IME composition dismisses an active suggestion and shows matches after committing', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const query = page.locator('#station-query');
  await query.fill('白馬');
  const hakuba = page.getByRole('option', { name: /白馬/ });
  await hakuba.waitFor();
  await query.press('ArrowDown');
  await query.dispatchEvent('compositionstart');
  await query.fill('妙高');
  await hakuba.waitFor({ state: 'hidden' });
  await query.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
  await query.dispatchEvent('compositionend', { data: '妙高' });
  await page.getByRole('option', { name: /関山/ }).waitFor();
});

for (const mode of ['suggestions visible', 'index unavailable', 'JavaScript disabled'] as const) {
  test(`Enter opens the full station directory with ${mode}`, async (t) => {
    const page = await browser.newPage({ javaScriptEnabled: mode !== 'JavaScript disabled' });
    t.after(() => page.close());
    await serveHome(page);
    if (mode === 'index unavailable') await page.route('**/pagefind/**', (route) => route.abort());
    await page.goto(origin + '/en');
    const query = page.locator('#station-query');
    const failed =
      mode === 'index unavailable'
        ? page.waitForEvent('requestfailed', {
            predicate: (request) => request.url().includes('/pagefind/'),
          })
        : undefined;
    await query.fill('Hakuba');
    if (mode === 'suggestions visible') await page.getByRole('option', { name: /Hakuba/ }).waitFor();
    await failed;
    await query.press('Enter');
    await page.waitForURL(origin + '/en/stations?q=Hakuba');
  });
}

for (const [path, language, name, term] of [
  ['/', 'Japanese', '検索', '白馬'],
  ['/en', 'English', 'Search', 'Hakuba'],
]) {
  test(`the ${language} submit button follows the search field and opens the directory`, async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    await serveHome(page);
    await page.goto(origin + path);
    const query = page.locator('#station-query');
    const submit = page.getByRole('button', { name, exact: true });
    assert.ok(await submit.isDisabled());
    await query.fill(' 　');
    assert.ok(await submit.isDisabled());
    await query.fill(term);
    assert.ok(await submit.isEnabled());
    await query.clear();
    assert.ok(await submit.isDisabled());
    await query.fill(term);
    await submit.click();
    const prefix = path === '/' ? '' : path;
    await page.waitForURL(origin + prefix + '/stations?' + new URLSearchParams({ q: term }));
  });
}

test('without JavaScript an empty search stays on the homepage and a valid button click submits', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const query = page.locator('#station-query');
  for (const term of ['', ' 　']) {
    await query.fill(term);
    await query.press('Enter');
    assert.equal(page.url(), origin + '/');
    assert.ok(await query.evaluate((input) => input.matches(':invalid')));
  }
  await query.fill('妙高');
  await page.getByRole('button', { name: '検索', exact: true }).click();
  await page.waitForURL(origin + '/stations?' + new URLSearchParams({ q: '妙高' }));
});

function pageBackground(page: Page) {
  return page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
}

test('the footer shows confirmed status beside three theme controls on narrow screens', async (t) => {
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, reducedMotion: 'no-preference' });
  t.after(() => page.close());
  await serveHome(page);
  const url = 'https://status.powdercrawl.com/index.json';
  let state = 'operational';
  let requested = () => {};
  const request = new Promise<void>((resolve) => (requested = resolve));
  let release = () => {};
  const checked = new Promise<void>((resolve) => (release = resolve));
  await page.route(url, async (route) => {
    requested();
    await checked;
    await route.fulfill({ json: { data: { attributes: { aggregate_state: state } } } });
  });
  await page.clock.install();
  await page.goto(origin);
  assert.equal(await page.locator('header .site-theme').count(), 0);
  const status = page.locator('footer .site-status a');
  const color = () => status.evaluate((link) => getComputedStyle(link).color);
  await status.scrollIntoViewIfNeeded();
  await request;
  assert.equal(await color(), 'rgba(0, 0, 0, 0)');
  release();
  await page.getByText('All systems normal').waitFor({ timeout: 5000 });
  assert.notEqual(await color(), 'rgba(0, 0, 0, 0)');
  const pulse = () => status.evaluate((link) => getComputedStyle(link, '::before').animationName);
  assert.equal(await pulse(), 'status-pulse');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await pulse(), 'none');
  const group = page.locator('footer .site-theme');
  assert.equal(await group.locator('button svg').count(), 3);
  const left = await status.boundingBox();
  const right = await group.boundingBox();
  assert.ok(left && right && left.x + left.width < right.x && right.x + right.width <= 320);
  assert.ok(Math.abs(left.y + left.height / 2 - right.y - right.height / 2) < 1);
  state = 'downtime';
  await page.clock.fastForward(61000);
  await page.getByText('ステータス', { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await pulse(), 'none');
});

test('the theme follows the system and remembers overrides across reloads and languages', async (t) => {
  const page = await browser.newPage({ colorScheme: 'dark' });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const root = page.locator('html');
  const dark = await pageBackground(page);
  assert.ok(await page.getByRole('button', { name: 'システム設定に従う', pressed: true }).isVisible());
  await page.emulateMedia({ colorScheme: 'light' });
  const light = await pageBackground(page);
  assert.notEqual(light, dark);

  await page.getByRole('button', { name: 'ダークモード' }).click();
  assert.equal(await root.getAttribute('data-theme'), 'dark');
  assert.equal(await pageBackground(page), dark);
  await page.reload();
  assert.equal(await pageBackground(page), dark);
  await page.getByRole('link', { name: 'English', exact: true }).click();
  await page.waitForURL(origin + '/en');
  assert.equal(await pageBackground(page), dark);
  await page.getByRole('button', { name: 'Light mode' }).click();
  assert.equal(await root.getAttribute('data-theme'), 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.equal(await pageBackground(page), light);
  assert.ok(await page.getByRole('button', { name: 'Light mode', pressed: true }).isVisible());
  await page.getByRole('button', { name: 'Use system setting' }).press('Space');
  assert.equal(await root.getAttribute('data-theme'), null);
  assert.equal(await pageBackground(page), dark);
  await page.reload();
  assert.ok(await page.getByRole('button', { name: 'Use system setting', pressed: true }).isVisible());
  await page.emulateMedia({ colorScheme: 'light' });
  assert.equal(await pageBackground(page), light);
});

test('the theme can still change on the guide when storage is blocked', async (t) => {
  const page = await browser.newPage({ colorScheme: 'light' });
  t.after(() => page.close());
  await serveHome(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Storage blocked', 'SecurityError');
      },
    });
  });
  await page.goto(origin + '/en/docs');
  const light = await pageBackground(page);
  await page.getByRole('button', { name: 'Dark mode' }).click();
  assert.notEqual(await pageBackground(page), light);
  await page.getByRole('button', { name: 'Light mode' }).click();
  assert.equal(await pageBackground(page), light);
  assert.deepEqual(await page.pageErrors(), []);
});

test('the language link fits beside navigation in both header layouts', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await serveHome(page);
  for (const path of ['/', '/en']) {
    await page.goto(origin + path);
    await page.evaluate(() => document.fonts.ready);
    for (const width of [320, 831, 832, 1280]) {
      await page.setViewportSize({ width, height: 720 });
      const mobile = width < 832;
      const link = page.locator('.site-language');
      assert.equal(await link.getAttribute('aria-label'), path === '/' ? 'English' : '日本語');
      assert.equal((await link.locator('svg').boundingBox())?.width, mobile ? 20 : 18);
      const boxes = await page
        .locator('.site-header-frame > :visible')
        .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
      assert.equal(boxes.length, 3);
      if (!mobile) {
        const links = page.locator('.site-desktop-nav > a');
        assert.ok(
          await links.evaluateAll((items) => new Set(items.map((el) => el.getBoundingClientRect().top)).size === 1),
          'desktop navigation stays on one line',
        );
      }
      assert.ok(boxes[0].right <= boxes[1].left && boxes[1].right <= boxes[2].left && boxes[2].right <= width);
    }
  }
});

test('without JavaScript the footer hides theme controls and the site follows the system', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false, colorScheme: 'light' });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const light = await pageBackground(page);
  assert.ok(await page.locator('footer .site-theme').isHidden());
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.notEqual(await pageBackground(page), light);
  await page.setViewportSize({ width: 320, height: 568 });
  const language = page.getByRole('link', { name: 'English', exact: true });
  assert.ok(await language.isVisible());
  assert.ok(await language.locator('span').isHidden());
  assert.equal((await language.locator('svg').boundingBox())?.width, 20);
  await page.locator('.site-mobile-nav > summary').click();
  const status = page.locator('footer .site-status a');
  assert.equal(await status.innerText(), 'ステータス');
  assert.notEqual(await status.evaluate((link) => getComputedStyle(link).color), 'rgba(0, 0, 0, 0)');
});

test('the places menu opens on a click and closes on Escape, Tab or a click outside it', async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, colorScheme: 'light' });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const menu = page.locator('.site-dropdown').nth(1);
  const toggle = menu.locator('> summary');
  const isOpen = async () => (await menu.getAttribute('open')) !== null;
  const hasFocus = (locator: Locator) => locator.evaluate((element) => element === document.activeElement);

  await toggle.hover();
  assert.equal(await isOpen(), false);
  await toggle.press('Enter');
  await menu.getByRole('link').first().press('Escape');
  assert.equal(await isOpen(), false);
  assert.ok(await hasFocus(toggle));

  await toggle.press('Enter');
  await menu.getByRole('link').last().press('Tab');
  assert.equal(await isOpen(), false);
  const weather = page.locator('.site-dropdown').last().locator('summary');
  assert.ok(await hasFocus(weather));
  await weather.click();
  await toggle.click();
  assert.equal(await page.locator('.site-dropdown[open]').count(), 1);
  await toggle.click();

  await toggle.click();
  await menu.locator('ul').first().dispatchEvent('pointerdown');
  assert.equal(await isOpen(), true);
  await page
    .locator('h1')
    .first()
    .click({ position: { x: 4, y: 4 } });
  assert.equal(await isOpen(), false);

  // The browser may keep this page in memory and show it again when the reader goes back.
  await toggle.click();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  assert.equal(await isOpen(), false);
});

test('every dropdown item can be reached above the page in both languages', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  t.after(() => page.close());
  await serveHome(page);
  for (const path of ['/', '/en']) {
    for (const [width, height] of [
      [832, 360],
      [1280, 720],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto(origin + path);
      const menus = await page.locator('.site-dropdown').all();
      assert.equal(menus.length, 3);
      for (const [index, menu] of menus.entries()) {
        await menu.locator('> summary').click();
        assert.equal(await page.locator('.site-dropdown[open]').count(), 1);
        const panel = await menu.locator('> ul').boundingBox();
        assert.ok(panel && panel.x >= 0 && panel.x + panel.width <= width && panel.y + panel.height <= height);
        const links = await menu.getByRole('link').all();
        assert.equal(links.length, [3, 3, 5][index]);
        for (const link of links) await link.click({ trial: true });
      }
    }
  }
});

test('the mobile menu still handles Escape on cached pages without footer controls', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.setContent(`<header>
    <button class="site-theme" hidden></button>
    <details class="site-mobile-nav"><summary>Menu</summary><a href="/">Home</a></details>
  </header><footer></footer>`);
  await page.addScriptTag({ path: fileURLToPath(new URL('site-header.js', assets)) });
  assert.deepEqual(await page.pageErrors(), []);
  assert.ok(await page.locator('.site-theme').isHidden());
  await page.locator('summary').press('Enter');
  await page.getByRole('link').press('Escape');
  assert.equal(await page.locator('details').getAttribute('open'), null);
});

test('Tab leaves the mobile menu and Escape restores the toggle focus', async (t) => {
  const page = await browser.newPage({ viewport: { width: 375, height: 568 }, colorScheme: 'light' });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin);
  const menu = page.locator('.site-mobile-nav');
  const toggle = menu.locator('> summary');
  await toggle.press('Enter');
  await menu.getByRole('link').last().press('Tab');
  assert.equal(await menu.getAttribute('open'), null);
  assert.equal(await page.locator('.connect-trigger').evaluate((button) => button === document.activeElement), true);

  await toggle.press('Enter');
  await menu.getByRole('link').first().press('Escape');
  assert.equal(await menu.getAttribute('open'), null);
  assert.equal(await toggle.evaluate((element) => element === document.activeElement), true);
});

test('a tap outside the mobile menu closes it, and a tap inside keeps it open', async (t) => {
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 375, height: 667 }, colorScheme: 'light' });
  t.after(() => page.close());
  await serveHome(page);
  await page.goto(origin + '/en');
  const menu = page.locator('.site-mobile-nav');
  await menu.locator('> summary').tap();
  assert.notEqual(await menu.getAttribute('open'), null);
  const panel = menu.locator('nav');
  const bounds = await panel.boundingBox();
  assert.ok(bounds && bounds.width === 375 && bounds.x === 0);
  assert.equal(await panel.getByRole('link').count(), 2);
  const toggles = panel.locator('summary');
  await toggles.first().tap();
  await toggles.last().tap();
  assert.equal(await panel.locator('details[open]').count(), 2);
  assert.ok(await panel.getByRole('link', { name: 'Weather map' }).isVisible());
  await panel.getByRole('link', { name: 'Guide' }).scrollIntoViewIfNeeded();
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  await menu.locator('> summary').tap();
  await menu.locator('> summary').tap();
  assert.equal(await panel.locator('details[open]').count(), 0);
  await page.touchscreen.tap(150, 620);
  assert.equal(await menu.getAttribute('open'), null);
});

for (const width of [320, 1308]) {
  test(`the opening composer sits at the top of a stable chat window at ${width}px`, async (t) => {
    const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: 'no-preference' });
    t.after(() => page.close());
    await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') });
    await serveHome(page);
    const script = Promise.withResolvers<void>();
    await page.route('**/home-chat.js', async (route) => {
      await script.promise;
      await route.fallback();
    });
    await page.goto(origin + '/#chat-title', { waitUntil: 'commit' });
    const demo = page.locator('[data-chat-demo]');
    const faq = page.locator('.home-faq');
    const layout = async () => ({
      chatHeight: await demo.evaluate((element) => element.getBoundingClientRect().height),
      faqTop: await faq.evaluate((element) => element.getBoundingClientRect().top + scrollY),
    });
    let initial: Awaited<ReturnType<typeof layout>>;
    try {
      await faq.waitFor();
      await page.waitForFunction(() =>
        [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].every((link) => link.sheet),
      );
      await page.evaluate(() => document.fonts.ready.then(() => true));
      initial = await layout();
    } finally {
      script.resolve();
    }
    const pause = demo.getByRole('button', { name: '一時停止' });
    await pause.click();
    await page.clock.pauseAt(new Date('2026-01-01T10:01:00Z'));
    assert.equal(await demo.getAttribute('data-chat-typing'), '');
    const activeScene = demo.locator('[data-chat-scene]:not([data-chat-concealed])');
    const scenes = demo.locator('[data-chat-scene]');
    assert.equal(await scenes.count(), 5);
    assert.equal(await activeScene.getAttribute('aria-label'), await scenes.first().getAttribute('aria-label'));
    const paused = await layout();
    for (const [owner, content, id] of [
      ['.chat-stage', '.chat-window', 'chat-sample'],
      ['.depth-chart', '.depth-chart', 'depth-sample'],
    ]) {
      assert.equal(await page.locator(owner).getAttribute('aria-describedby'), id);
      const label = page.locator('#' + id);
      assert.equal(await label.innerText(), 'SAMPLE DATA');
      const box = await page.locator(content).boundingBox();
      const caption = await label.boundingBox();
      const button = await label.locator('+ button').boundingBox();
      assert.ok(box && caption && button);
      assert.ok(button.y >= box.y + box.height - 1 && button.x > caption.x + caption.width - 1);
      assert.ok(Math.abs(button.x + button.width - box.x - box.width) <= 12);
      assert.ok(Math.abs(caption.y + caption.height / 2 - button.y - button.height / 2) < 1);
    }
    const faqBox = await faq.boundingBox();
    const crystal = await page.locator('.home-snowflake canvas').boundingBox();
    const footer = await page.locator('footer').boundingBox();
    assert.ok(faqBox && crystal && footer);
    assert.ok(crystal.y >= faqBox.y + faqBox.height && crystal.y + crystal.height <= footer.y);
    assert.ok(Math.abs(paused.chatHeight - initial.chatHeight) <= 1, JSON.stringify({ initial, paused }));
    assert.ok(Math.abs(paused.faqTop - initial.faqTop) <= 1, JSON.stringify({ initial, paused }));
    const transcript = await demo.ariaSnapshot();
    for (const scene of await scenes.all()) {
      const prompt = await scene.locator('[data-chat-prompt]').first().textContent();
      assert.ok(prompt && transcript.includes(prompt), 'screen readers can read each conversation');
    }
    const composer = demo.locator('[data-chat-composer]');
    const composerPosition = () =>
      composer.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished));
        const frame = element.closest('.chat-window')!.getBoundingClientRect();
        const input = element.getBoundingClientRect();
        return (input.top + input.height / 2 - frame.top) / frame.height;
      });
    const openingPosition = await composerPosition();
    assert.ok(openingPosition > 0 && openingPosition < 0.35, 'the first input starts near the top');
    await demo.getByRole('button', { name: '再開' }).click();
    await runChatFor(page, 3000);
    const turns = activeScene.locator('[data-chat-turn]');
    assert.equal(
      await turns.first().locator('[data-chat-answer]').getAttribute('data-chat-concealed'),
      null,
      'the first answer appears within three seconds',
    );
    assert.equal(await turns.last().getAttribute('data-chat-concealed'), '');
    const sentPosition = await composerPosition();
    assert.ok(sentPosition > 0.65 && sentPosition < 1, 'the composer returns to the bottom after sending');
    assert.deepEqual(await layout(), paused);
    for (let tick = 0; tick < 30 && (await turns.last().getAttribute('data-chat-concealed')) !== null; tick++) {
      await runChatFor(page, 250);
    }
    assert.equal(await turns.last().getAttribute('data-chat-concealed'), null);
    assert.equal(
      await turns.last().locator('[data-chat-question]').getAttribute('data-chat-concealed'),
      '',
      'the follow-up is still being typed',
    );
    assert.equal(await composerPosition(), sentPosition);
  });
}

test('playback makes each conversation’s data link available in turn before looping', async (t) => {
  const page = await browser.newPage({ reducedMotion: 'no-preference' });
  t.after(() => page.close());
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') });
  await serveHome(page);
  await page.goto(origin + '/#chat-title');
  // An installed clock keeps running in real time, so playback could move on between two reads of one tick.
  await page.clock.pauseAt(new Date('2026-01-01T10:01:00Z'));
  const demo = page.locator('[data-chat-demo]');
  await demo.scrollIntoViewIfNeeded();
  const links = demo.locator('a[href]:not([inert])');
  const visited: string[] = [];
  const openings: string[] = [];
  const expected = [
    '/stations/48141',
    '/stations/14191',
    '/regions/nagano/rankings/snowfall/6h',
    '/stations/16217/hourly',
    '/stations/31482',
    '/stations/48141',
  ];
  for (let tick = 0; tick < 160 && visited.length < expected.length; tick++) {
    await runChatFor(page, 750);
    const shown = demo.locator('[data-chat-scene]:not([data-chat-concealed])');
    const href = await shown.locator('a').getAttribute('href');
    assert.ok(href);
    if (openings.at(-1) !== href) openings.push(href);
    if (await shown.locator('[data-chat-schedule]').count()) {
      assert.equal(await demo.getAttribute('data-chat-typing'), null);
    }
    const count = await links.count();
    assert.ok(count <= 1, 'only the currently displayed link can receive keyboard focus');
    if (count) {
      const href = await links.getAttribute('href');
      assert.ok(href);
      if (visited.at(-1) !== href) visited.push(href);
    }
  }
  assert.deepEqual(openings, expected);
  assert.deepEqual(visited, expected);
});

test('the snow depth illustration changes rank and bar width, pauses and loops', async (t) => {
  const page = await browser.newPage({ reducedMotion: 'no-preference' });
  t.after(() => page.close());
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') });
  await serveHome(page);
  await page.goto(origin);
  await page.clock.pauseAt(new Date('2026-01-01T10:01:00Z'));
  const demo = page.locator('.depth-race');
  const leader = demo.locator('li').first();
  const width = () => leader.locator('.depth-bar').evaluate((bar) => bar.getBoundingClientRect().width);
  assert.match(await leader.innerText(), /Nozawa Onsen\s*139 cm/, 'offscreen playback stays at the start');
  const initialWidth = await width();
  await demo.scrollIntoViewIfNeeded();
  await demo.getByRole('button', { name: 'Pause snow depth animation' }).click();
  await page.clock.runFor(4000);
  assert.match(await leader.innerText(), /139 cm/);
  await demo.getByRole('button', { name: 'Resume snow depth animation' }).click();
  await page.clock.runFor(4000);
  assert.match(await leader.innerText(), /Hakuba\s*144 cm/);
  assert.ok((await width()) > initialWidth);
  await page.clock.runFor(2800);
  assert.match(await leader.innerText(), /Tsunan\s*158 cm/);
  await page.clock.runFor(8400);
  assert.match(await leader.innerText(), /Nozawa Onsen\s*139 cm/);
});

for (const mode of ['no JavaScript', 'reduced motion'] as const) {
  test(`the snow depth illustration is static and fits a narrow screen with ${mode}`, async (t) => {
    const page = await browser.newPage({
      javaScriptEnabled: mode !== 'no JavaScript',
      reducedMotion: mode === 'reduced motion' ? 'reduce' : 'no-preference',
      viewport: { width: 320, height: 568 },
    });
    t.after(() => page.close());
    await serveHome(page);
    await page.goto(origin + '/en');
    const demo = page.locator('.depth-race');
    await demo.scrollIntoViewIfNeeded();
    assert.equal(await demo.locator('li').count(), 5);
    assert.match(await demo.locator('li').first().innerText(), /Nozawa\s+Onsen\s*139 cm/);
    assert.ok(await demo.locator('ol').evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.ok(await demo.locator('button').isHidden());
  });

  test(`all five conversations and their data links are visible in reading order with ${mode}`, async (t) => {
    const page = await browser.newPage({
      javaScriptEnabled: mode !== 'no JavaScript',
      reducedMotion: mode === 'reduced motion' ? 'reduce' : 'no-preference',
      viewport: { width: 320, height: 568 },
    });
    t.after(() => page.close());
    await serveHome(page);
    await page.goto(origin + '/en');
    assert.equal(await page.locator('[data-chat-pause]').isVisible(), false);
    const scenes = await page.locator('[data-chat-scene]').all();
    assert.equal(scenes.length, 5);
    let previousBottom = 0;
    for (const scene of scenes) {
      const box = await scene.boundingBox();
      assert.ok(box && box.height > 0 && box.y >= previousBottom);
      const ranking = scene.getByRole('list');
      assert.ok(await ranking.isVisible());
      assert.ok(
        await ranking.evaluate((list) => list.scrollWidth <= list.clientWidth),
        'ranking rows fit on a narrow screen',
      );
      assert.equal(await scene.getByRole('link').first().isVisible(), true);
      previousBottom = box.y + box.height;
    }
  });
}
