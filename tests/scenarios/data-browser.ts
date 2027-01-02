import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { DAY, dailySourceUrl, HOUR, JST, jstDayStart, sourceUrl } from '@powdercrawl/snow-data/jma/source';
import { placeDirectory, upperAirReferenceAt } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { type Browser, chromium, type Locator, type Page } from 'playwright-core';
import { createWebApp } from '../../apps/worker/src/web';
import { applyMigrations } from '../support/migrations.mjs';

const origin = 'https://powder.example';
const assets = new URL('../../apps/worker/public/', import.meta.url);
const app = createWebApp();
const hour = Math.floor(Date.now() / HOUR) * HOUR;
const day = jstDayStart(hour) - DAY;
let runtime: Miniflare;
let db: D1Database;
let hakubaElevation: number | null;
let soyamisakiElevation: number | null;
let browser: Browser;

before(async () => {
  browser = await chromium.launch({ channel: 'chrome' });
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response() } }',
      d1Databases: ['DB'],
    }),
  );
  db = await runtime.getD1Database('DB');
  await applyMigrations(db);
  [hakubaElevation, soyamisakiElevation] = await Promise.all(
    ['48141', '11001'].map((id) =>
      db.prepare('SELECT elevation FROM stations WHERE id = ?').bind(id).first<number>('elevation'),
    ),
  );
  await db
    .prepare(`WITH sample (id, snowfall, quality) AS (VALUES
      ('48141', 0, 5), ('48031', 0, 8), ('11016', 12, 8),
      ('14163', 8, 8), ('54816', 26, 8), ('54841', 26, 8),
      ('11061', 22, 8), ('11076', 18, 8), ('11121', 15, 8),
      ('11176', 6, 8), ('11276', 3, 8))
    INSERT INTO observations
    (station_id, observed_at, snow_depth, snow_depth_quality, snow_depth_status, snowfall_24h,
     snowfall_24h_quality, snowfall_24h_status, extras, fetched_at, published_at)
    SELECT id, ?, 47, 8, 'observed', snowfall, quality, 'observed', CASE WHEN id='48141' THEN json_object('preall', json_array(0.5,8,1,8,2,8,3,8,4.5,8,5,8,6,8,7,8),
       'mxtemsadext', json_array(6.4,8,1,29,8), 'mntemsadext', json_array(-4.1,8,0,22,8),
       'mxwsp', json_array(2.4,8,'北北東',8,1,30,8), 'gust', json_array(5.2,8,'北北西',5,1,26,8)) ELSE '{}' END, ?, ? FROM sample`)
    .bind(hour, hour + 60_000, hour + 120_000)
    .run();
  await db
    .prepare(`INSERT INTO hourly_weather(station_group, observed_at, readings, fetched_at, published_at)
    VALUES ('48', ?1, '{"48141":[0,0,0,0,0,0,93,0,0.1,0]}', ?2, ?3), ('50', ?1, '{"50066":[-2.1,0,null,null,null,null]}', ?2, ?3)`)
    .bind(hour, hour + 180_000, hour + 240_000)
    .run();
  await db
    .prepare(`INSERT INTO hourly_snowfall
    (station_id, observed_at, value, quality, state, fetched_at, published_at)
    VALUES ('48141', ?, 3, 0, 'observed', ?, ?)`)
    .bind(hour, hour + 180_000, hour + 240_000)
    .run();
  await db
    .prepare(`INSERT INTO hourly_precipitation(station_group, observed_at, readings, fetched_at, published_at)
    VALUES ('12', ?, '{"12066":[0,8,1,8,2,8,3,8,4.5,8,5,8,6,8,7,8]}', ?, ?)`)
    .bind(hour, hour + 60_000, hour + 120_000)
    .run();
  await db
    .prepare(`INSERT INTO daily_precipitation(station_group, day, readings, fetched_at, published_at)
    VALUES ('12', ?, '{"12066":[9.5,8]}', ?, ?)`)
    .bind(day, day + DAY + 180_000, day + DAY + 240_000)
    .run();
  await db
    .prepare(`INSERT INTO daily_precipitation(station_group, day, readings, fetched_at, published_at)
    VALUES ('48', ?, '{"48141":[9.5,8]}', ?, ?)`)
    .bind(day, day + DAY + 180_000, day + DAY + 240_000)
    .run();
  await db
    .prepare(`INSERT INTO daily_observations
    (station_id, day, snow_depth_max, snow_depth_max_quality, snow_depth_max_status, snowfall_24h_max,
     snowfall_24h_max_quality, snowfall_24h_max_status, fetched_at, published_at, source_kind)
    VALUES ('48141', ?, 55, 8, 'observed', 12, 8, 'observed', ?, ?, 'daily')`)
    .bind(day, day + DAY + 60_000, day + DAY + 120_000)
    .run();
});
after(async () => {
  await Promise.all([runtime?.dispose(), browser?.close()]);
});

async function serveData(page: Page, site = origin) {
  await page.route('https://status.powdercrawl.com/index.json', (route) => route.abort());
  await page.route(site + '/**', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().isNavigationRequest() || url.pathname.endsWith('.md')) {
      const response = await app.request(url.href, {}, { DB: db });
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    }
    return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), assets)) });
  });
}

// The typed station names are decoration. A page whose HTML lacks them, such as HTML from an older
// release served next to newer scripts during a rollout, must still search.
test('search works when the page has no typing overlay', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  await serveData(page);
  await page.route(origin + '/', async (route) => {
    const response = await app.request(origin + '/', {}, { DB: db });
    const html = await response.text();
    const withoutTyping = html.replace(/<span class="query-typing"[^>]*><\/span>/g, '');
    assert.notEqual(withoutTyping, html);
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: withoutTyping });
  });
  await page.goto(origin);
  await page.locator('#station-query').fill('白馬');
  await page.getByRole('option', { name: /白馬/ }).and(page.locator('[href="/stations/48141"]')).waitFor();
  assert.deepEqual(errors, []);
});

async function clickHeaderLink(page: Page, selector: string) {
  const link = page.getByRole('banner').locator(selector).filter({ visible: true });
  // Depending on the width, the link may be inside a menu that is still closed.
  const menus = page.locator('header details').filter({ has: page.locator(selector) });
  for (const menu of await menus.all()) {
    const toggle = menu.locator('> summary');
    if ((await toggle.isVisible()) && (await menu.getAttribute('open')) === null) await toggle.click();
  }
  await link.click();
}

test('the header leads to the ski resort and mountain lists without JavaScript', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  t.after(() => page.close());
  await serveData(page);
  const mountains = placeDirectory('mountain').prefectures.find(({ id }) => id === 'nagano')!.count;
  for (const [width, prefix, nagano] of [
    [1280, '', '長野県'],
    [320, '/en', 'Nagano'],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(origin + prefix + '/docs');
    await clickHeaderLink(page, 'a[href="' + prefix + '/ski-resorts"]');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.locator('#areas').getByRole('link', { name: nagano, exact: true }).click();
    assert.equal(page.url(), origin + prefix + '/ski-resorts#nagano');
    // The sticky header must not cover the prefecture the reader jumped to.
    const header = await page.getByRole('banner').boundingBox();
    const heading = await page.getByRole('heading', { name: nagano, exact: true }).boundingBox();
    assert.ok(header && heading && heading.y >= header.y + header.height && heading.y < 400);

    await clickHeaderLink(page, 'a[href="' + prefix + '/mountains"]');
    await page.locator('#areas').getByRole('link', { name: nagano, exact: true }).click();
    assert.equal(page.url(), origin + prefix + '/mountains/nagano');
    assert.equal(await page.locator('#mountains tbody tr').count(), mountains);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);

    await clickHeaderLink(page, 'a[href="' + prefix + '/ski-resorts"]');
    const query = page.getByRole('searchbox');
    await query.fill('白馬');
    await query.press('Enter');
    const search = new URLSearchParams({ q: '白馬', kind: 'ski_resort' });
    await page.waitForURL(origin + prefix + '/observations/nearby-snow?' + search);
    assert.equal(await query.inputValue(), '白馬');
    assert.ok(await page.getByRole('link', { name: '白馬八方尾根スキー場', exact: true }).isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
});

test('station directory links and long search terms fit on a narrow screen without JavaScript', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 800 } });
  t.after(() => page.close());
  await serveData(page);
  const path = origin + '/en/stations';
  await page.goto(path);
  await page.getByRole('link', { name: /^Tohoku \(\d+\)$/ }).click();
  assert.equal(page.url(), path + '?region=tohoku');
  const query = 'a'.repeat(100);
  await page.getByRole('searchbox').fill(query);
  await page.getByRole('searchbox').press('Enter');
  await page.waitForURL(path + '?q=' + query + '&region=tohoku');
  const title = 'Station directory · Tohoku · Results for “' + query + '”';
  assert.equal(await page.getByRole('heading', { level: 1 }).textContent(), title);
  assert.ok((await page.locator('.data-format a').innerText()).includes(title));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test('the station list suggests stations, and clearing its search lists every station again', async (t) => {
  const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
  t.after(() => page.close());
  await serveData(page);
  await page.goto(origin + '/stations?element=snow_depth');
  const query = page.locator('#station-query');
  const rows = page.getByRole('table').locator('tbody tr');
  const total = await rows.count();
  await query.press('Enter');
  assert.ok(await query.evaluate((input) => input.matches(':invalid')), 'nothing to search for or to clear yet');

  await query.fill('妙高');
  const sekiyama = page.getByRole('option', { name: /関山/ });
  await sekiyama.waitFor();
  assert.ok(
    await sekiyama.evaluate((option) => {
      const { x, y, width, height } = option.getBoundingClientRect();
      return option.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }),
    'suggestions cover the table and its sticky first column',
  );
  await query.press('Enter');
  await page.waitForURL(origin + '/stations?' + new URLSearchParams({ q: '妙高', element: 'snow_depth' }));
  assert.equal(await rows.count(), 1);
  assert.ok((await rows.innerText()).includes('関山'));

  await query.clear();
  await query.press('Enter');
  await page.waitForURL(origin + '/stations?q=&element=snow_depth');
  assert.equal(await rows.count(), total);
  await query.fill('白馬');
  await page.getByRole('option', { name: /白馬/ }).first().click();
  await page.waitForURL(origin + '/stations/48141');
});

test('upper-air tables link to the same sounding at the launch site in both languages without JavaScript', async (t) => {
  const ref = upperAirReferenceAt(hour);
  await db.batch([
    db
      .prepare(`INSERT INTO upper_air_reports
      (report_id,wmo_id,reference_at,launch_at,bulletin,bbb,update_sequence,cache_modified_at,source_url,fetched_at,body_digest)
      VALUES('a','47412',?,?,'IUKC61RJTD','',0,?,'https://cache.example/file.bufr',?,'digest')`)
      .bind(ref, ref - 1_785_000, ref + 1, ref + 2),
    db.prepare(
      "INSERT INTO upper_air_levels VALUES ('a',850,248,27155,1479,178,76,23891), ('a',700,600,NULL,2990,0,0,27315)",
    ),
    db.prepare("INSERT INTO upper_air_current VALUES(?,'47412','a',?)").bind(ref, ref + 3),
  ]);
  const clock = (time: number) => new Date(time + 9 * HOUR).toISOString().slice(11, 19);
  const page = await browser.newPage({ javaScriptEnabled: false });
  t.after(() => page.close());
  await serveData(page);
  const checkTable = async (width: number) => {
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    const region = page.locator('.scroll[role="region"][tabindex="0"]');
    for (const table of await region.all())
      assert.equal(await table.evaluate((el) => el.scrollWidth > el.clientWidth), width === 320);
  };
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [prefix, station, missing, absent] of [
      ['', '札幌', '欠測', '指定面なし'],
      ['/en', 'Sapporo', 'Missing', 'Level absent'],
    ]) {
      await page.goto(origin + prefix + '/docs');
      await clickHeaderLink(page, 'a[href="' + prefix + '/upper-air"]');
      await checkTable(width);
      const times = [clock(ref - 1_785_000 + 248_000), clock(ref - 1_785_000 + 600_000), '—'];
      for (const [id, values] of [
        ['soundings', ['-1.60 °C', missing, absent]],
        ['dew-point', ['-34.24 °C', '0.00 °C', absent]],
        ['humidity', ['6.2 %', missing, absent]],
      ] as const) {
        const cells = page
          .locator('#' + id)
          .getByRole('row')
          .filter({ hasText: station })
          .locator('td');
        assert.deepEqual(
          (await cells.allTextContents()).slice(0, 3),
          values.map((v, i) => v + times[i]),
        );
        for (const below of await cells.evaluateAll((cells) =>
          cells.slice(0, 3).map((cell) => {
            const range = document.createRange();
            range.selectNodeContents(cell.firstChild!);
            return cell.querySelector('small')!.getBoundingClientRect().top >= range.getBoundingClientRect().bottom - 1;
          }),
        ))
          assert.ok(below);
      }
      const row = page.locator('#soundings').getByRole('row').filter({ hasText: station });
      await row.getByRole('link', { name: station + ' (47412)' }).click();
      const anchor = '#sounding-' + jstTimestamp(ref).slice(0, 13).replace('T', '-');
      assert.equal(page.url(), origin + prefix + '/upper-air/47412' + anchor);
      assert.ok(await page.locator(anchor + ' table').isVisible());
      await checkTable(width);
      assert.deepEqual(
        (await page.getByRole('row').filter({ hasText: '850 hPa' }).locator('td').allTextContents()).slice(0, 6),
        ['-1.60 °C', '-34.24 °C', '6.2 %', '1479 gpm', '178°', '7.6 m/s'],
      );
      assert.equal(
        await page.getByRole('link', { name: 'IUKC61RJTD · BUFR' }).getAttribute('href'),
        'https://cache.example/file.bufr',
      );
    }
  }
});

test('every page shares the home header and footer, but only the home page draws the grid', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  t.after(() => page.close());
  await serveData(page);
  const boxes = (selector: string, top = 0) =>
    page.locator(selector).evaluateAll(
      (elements, top) =>
        elements
          .filter((element) => element.checkVisibility())
          .map((element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return [element.textContent!.trim(), ...[x, y - top, width, height].map(Math.round)];
          }),
      top,
    );
  const measure = async (path: string) => {
    await page.goto(origin + path);
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    const footerTop = await page.locator('footer').evaluate((footer) => footer.getBoundingClientRect().top);
    return {
      header: await boxes('header, header :is(a, summary)'),
      footer: await boxes('footer, footer :is(b, a)', footerTop),
      links: await page
        .locator('header a:not([hreflang]), footer a')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href'))),
      grid: await page.evaluate(() => {
        const frame = document.querySelector('.site-header-frame')!;
        return [
          getComputedStyle(frame).borderLeftColor,
          getComputedStyle(frame, '::before').content,
          getComputedStyle(document.querySelector('.foot')!).borderLeftColor,
        ];
      }),
    };
  };
  const transparent = 'rgba(0, 0, 0, 0)';
  for (const width of [1280, 1000, 375]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [home, paths] of [
      ['/', ['/stations', '/ski-resorts', '/rankings', '/docs', '/unknown-page']],
      ['/en', ['/en/regions', '/en/mountains', '/en/privacy']],
    ] as const) {
      const expected = await measure(home);
      const [frameLine, joint, footLine] = expected.grid;
      assert.ok(frameLine !== transparent && joint !== 'none' && footLine !== transparent, 'grid on ' + home);
      // Footer links stay easy to tap: at least the 24px target size of WCAG 2.5.8.
      const footerLinks = (await boxes('footer a')).map(([label, , , , height]) => [label, Number(height) >= 24]);
      assert.deepEqual(
        footerLinks,
        footerLinks.map(([label]) => [label, true]),
        home + ' at ' + width + 'px',
      );
      for (const path of paths) {
        const actual = await measure(path);
        assert.deepEqual(actual.header, expected.header, path + ' at ' + width + 'px');
        assert.deepEqual(actual.footer, expected.footer, path + ' at ' + width + 'px');
        assert.deepEqual(actual.links, expected.links, path);
        assert.deepEqual(actual.grid, [transparent, 'none', transparent], path);
      }
    }
    await page.goto(origin + '/terms#liability');
    const { scrolled, header, section, insets } = await page.evaluate(() => {
      const { top, bottom } = document.querySelector('header')!.getBoundingClientRect();
      return {
        scrolled: scrollY,
        header: { top, bottom },
        section: document.getElementById('liability')!.getBoundingClientRect().top,
        insets: ['.site-header-frame', '.foot'].map(
          (selector) => getComputedStyle(document.querySelector(selector)!).paddingLeft,
        ),
      };
    });
    assert.ok(scrolled > 0, 'the fragment scrolls the terms at ' + width + 'px');
    assert.equal(header.top, 0);
    assert.ok(section >= header.bottom, `#liability starts at ${section}px under a ${header.bottom}px header`);
    assert.equal(insets[1], insets[0], 'the footer content lines up with the header at ' + width + 'px');
  }
});

test('guides, legal pages and error pages share one layout on mobile and desktop', async (t) => {
  const site = 'https://long-staging-hostname.layout-regression.example';
  const page = await browser.newPage({ javaScriptEnabled: false });
  t.after(() => page.close());
  await serveData(page, site);
  const headingLayout = () =>
    page.locator('main h1').evaluate((title) => {
      const bounds = title.getBoundingClientRect();
      const style = getComputedStyle(title);
      return {
        left: bounds.left,
        top: bounds.top,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        headerHeight: document.querySelector('header')!.getBoundingClientRect().height,
      };
    });
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const prefix of ['', '/en']) {
      await page.goto(site + prefix + '/docs');
      const expectedLayout = await headingLayout();
      for (const [path, status] of [
        ['/docs', 200],
        ['/methodology', 200],
        ['/docs/mcp', 200],
        ['/terms', 200],
        ['/privacy', 200],
        ['/stations/48141/hourly?hours=337', 400],
        ['/unknown-page', 404],
      ] as const) {
        const url = new URL(prefix + path, site);
        const response = await page.goto(url.href);
        assert.equal(response?.status(), status, url.href);
        assert.deepEqual(await headingLayout(), expectedLayout, page.url());
        const markdown = page.getByRole('main').getByRole('link', { name: /Markdown/i });
        assert.equal(await markdown.getAttribute('href'), url.pathname + '.md' + url.search);
        const linkBox = await markdown.boundingBox();
        const lastSection = await page.locator('main section').last().boundingBox();
        assert.ok(linkBox && lastSection && linkBox.y >= lastSection.y + lastSection.height, page.url());
        assert.ok(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth <= window.innerWidth &&
              [...document.querySelectorAll('main .scroll')].every(
                (region) => region.scrollWidth <= region.clientWidth,
              ),
          ),
          page.url(),
        );
        if (path === '/docs/mcp') {
          const endpoint = page.getByText(site + '/mcp', { exact: true });
          assert.ok(await endpoint.isVisible());
          assert.ok(await endpoint.evaluate((el) => el.scrollWidth <= el.clientWidth), 'connection URL fits the page');
          const tools = page.getByRole('table', { name: prefix ? 'Read-only tools' : '読み取り専用ツール' });
          const identifiers = tools.getByRole('rowheader');
          if (width === 1280) {
            assert.ok(
              await identifiers.evaluateAll((headers) =>
                headers.every((header) => {
                  const range = document.createRange();
                  range.selectNodeContents(header);
                  return range.getClientRects().length === 1;
                }),
              ),
              'desktop tool names fit on one line',
            );
          }
          assert.deepEqual(await identifiers.allTextContents(), [
            'search_stations',
            'list_regions',
            'find_nearby_stations',
            'get_nearby_snow',
            'get_live_cameras',
            'get_latest_observations',
            'get_observation_history',
            'get_rankings',
            'get_snowfall_totals',
            'compare_stations',
            'get_statistics',
            'search_observations',
            'get_upper_air_observations',
            'get_upper_air_history',
            'show_snow_cover',
            'show_weather_map',
            'get_weather_forecast',
            'compare_places',
          ]);
        }
        if (status >= 400) {
          const directory = page
            .getByRole('main')
            .getByRole('link', { name: prefix ? 'Station directory' : '観測所一覧' });
          assert.ok(await directory.isVisible());
          await directory.click();
          assert.equal(page.url(), site + prefix + '/stations');
        }
      }
    }
  }
});

async function checkDataTable(page: Page, expectedValue: string, name: string | RegExp = /\S/) {
  const main = page.getByRole('main');
  const table = main.getByRole('table', { name }).filter({ hasText: expectedValue }).first();
  assert.ok(await table.isVisible(), page.url());
  assert.ok(await table.getByRole('columnheader').count());
  const markdown = main.getByRole('link', { name: /Markdown/i }).first();
  assert.ok(await markdown.isVisible());
  const href = await markdown.getAttribute('href');
  assert.ok(href);
  const target = new URL(href, page.url());
  const current = new URL(page.url());
  assert.equal(target.pathname, current.pathname + '.md');
  assert.deepEqual([...target.searchParams].sort(), [...current.searchParams].sort());
  const precedesFirstTable = (link: Element) => {
    const firstTable = link.closest('main')?.querySelector('table');
    return Boolean(firstTable && link.compareDocumentPosition(firstTable) & Node.DOCUMENT_POSITION_FOLLOWING);
  };
  const methodology = main.getByRole('link', { name: /^(指標と品質|Metrics and quality)$/ }).first();
  assert.ok(await methodology.evaluate(precedesFirstTable), 'the methodology link comes before the observation table');
  assert.ok(!(await markdown.evaluate(precedesFirstTable)), 'the Markdown version follows the observation table');
  assert.ok(await main.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url());
  return table;
}

test('nearby snow shows station readings and lets visitors switch origins and periods without JavaScript', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 800 } });
  t.after(() => page.close());
  await serveData(page);
  await page.goto(origin);
  await page.getByRole('radio', { name: '山', exact: true }).check();
  await page.locator('#mountain-query').fill('白馬岳');
  await page.locator('#mountain-query').press('Enter');
  await page.waitForURL('**/observations/nearby-snow?*');
  const readings = await checkDataTable(page, '24時間降雪量');
  const rows = readings.locator('tbody tr');
  assert.equal(await rows.count(), 5);
  assert.equal(await page.locator('[name=point]').count(), 0);
  assert.equal(await page.locator('[name=radius_km]').inputValue(), '50');
  assert.equal(await page.locator('[name=period_hours]').inputValue(), '24');
  assert.ok(await rows.first().locator('a[href$="/stations/48141"]').isVisible());
  const first = await rows.first().innerText();
  for (const text of ['白馬', '0 cm', '準正常値', '47 cm', hakubaElevation + ' m'])
    assert.ok(first.includes(text), first);
  assert.ok((await readings.innerText()).includes('欠測'));
  await page.getByRole('searchbox').fill('八方尾根');
  await page.getByRole('searchbox').press('Enter');
  await page.waitForURL(origin + '/observations/nearby-snow?' + new URLSearchParams({ q: '八方尾根' }));
  const matches = await checkDataTable(page, '白馬八方尾根スキー場');
  await matches.getByRole('link', { name: '白馬八方尾根スキー場' }).click();
  assert.equal(await page.locator('[name=point]').inputValue(), 'upper');
  const facts = page.locator('.data-facts');
  assert.ok((await facts.innerText()).includes('上部（推定）'));
  const radius = page.locator('[name=radius_km]');
  await radius.fill('0');
  assert.ok(await radius.evaluate((input: HTMLInputElement) => input.validity.rangeUnderflow));
  await radius.fill('30.5');
  await page.locator('[name=limit]').fill('2');
  await page.locator('[name=point]').selectOption('base');
  await page.locator('[name=period_hours]').selectOption('6');
  await page.getByRole('button', { name: '適用' }).click();
  assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), {
    place_id: 'ski-000360',
    point: 'base',
    period_hours: '6',
    radius_km: '30.5',
    limit: '2',
  });
  assert.ok((await facts.innerText()).includes('山麓（推定）'));
  const updated = await checkDataTable(page, '6時間降雪量');
  assert.equal(await updated.locator('tbody tr').count(), 2);
  await page.getByRole('link', { name: 'ライブカメラ', exact: true }).click();
  assert.equal(new URL(page.url()).hash, '#live-cameras');
  const cameras = await checkDataTable(page, 'アルペンクワッド', 'ライブカメラ');
  assert.ok(await cameras.evaluate((table) => table.scrollWidth <= table.parentElement!.clientWidth));
  const camera = cameras.getByRole('row').filter({ hasText: 'アルペンクワッド' });
  const listing = await camera.getByRole('link', { name: '公式サイト' }).getAttribute('href');
  const feed = await camera.getByRole('link', { name: 'YouTube' }).getAttribute('href');
  assert.ok(listing && feed);
  await page
    .getByRole('main')
    .getByRole('link', { name: /Markdown/ })
    .first()
    .click();
  const markdown = await page.locator('body').innerText();
  assert.ok(markdown.includes('## ライブカメラ') && markdown.includes(listing) && markdown.includes(feed));
  for (const text of ['山麓（推定）', '30.5 km', '6時間降雪量', '47 cm', sourceUrl('snc', hour), 'ski-resorts/LICENSE'])
    assert.ok(markdown.includes(text), text);
});

test('nearby snow offers an explicit radius expansion when there are no stations in range', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 800 } });
  t.after(() => page.close());
  await serveData(page);
  await page.goto(origin + '/en/observations/nearby-snow?q=礼文岳');
  assert.ok(await page.getByRole('heading', { name: 'No stations in range' }).isVisible());
  assert.equal(await page.getByRole('table').count(), 0);
  await page.getByRole('link', { name: 'Expand search to 100 km' }).click();
  assert.equal(new URL(page.url()).pathname, '/en/observations/nearby-snow');
  assert.equal(await page.locator('[name=radius_km]').inputValue(), '100');
  const table = await checkDataTable(page, '24-hour snowfall');
  assert.ok((await table.innerText()).includes('Snow depth'));
  assert.ok(await table.locator('a[href*="/en/stations/"]').first().isVisible());
  await table.getByRole('link').first().click();
  assert.match(page.url(), /\/en\/stations\/\d{5}$/);
});

async function checkHistory(
  page: Page,
  table: Locator,
  expected: {
    count: number;
    time: string;
    values: number[];
    source: string;
    updated: number[];
  },
) {
  const rows = table.locator('tbody > tr');
  const times = await rows
    .locator('th[scope="row"] time.history-time')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('datetime')));
  assert.equal(times.length, expected.count);
  for (let i = 1; i < times.length; i++) assert.ok(times[i - 1]! > times[i]!, 'latest date or hour first');
  const index = times.indexOf(expected.time);
  assert.ok(index >= 0, expected.time);
  const row = rows.nth(index);
  const values = await row.locator(':scope > td .quantity-number').allTextContents();
  assert.deepEqual(values, expected.values.map(String));
  assert.ok(
    await row.evaluate((el) => {
      const cells = Array.from((el as HTMLTableRowElement).cells);
      const region = el.closest('[role="region"]')!;
      region.scrollLeft = region.scrollWidth;
      const view = region.getBoundingClientRect();
      const [time, last] = [cells[0]!, cells.at(-1)!].map((cell) => cell.getBoundingClientRect());
      region.scrollLeft = 0;
      return time.left >= view.left - 1 && last.right <= view.right + 1 && last.left >= time.right - 1;
    }),
    'every history column scrolls into view beside the time',
  );

  const button = row.locator('button[popovertarget]').first();
  const detail = page.locator('div[popover][id="' + (await button.getAttribute('popovertarget')) + '"]');
  assert.equal(await detail.isVisible(), false);
  await button.press('Enter');
  await detail.waitFor({ state: 'visible' });
  assert.ok(await detail.locator('a[href="' + expected.source + '"]').isVisible(), 'source for this observation');
  for (const value of expected.updated) {
    const iso = jstTimestamp(value);
    assert.ok(
      await detail
        .locator('time[datetime="' + iso + '"]')
        .first()
        .isVisible(),
      iso,
    );
  }
  await page.keyboard.press('Escape');
  await detail.waitFor({ state: 'hidden' });
}

for (const { prefix, filters, name, width } of [
  { prefix: '', filters: {}, name: '白馬', width: 320 },
  { prefix: '/en', filters: { region: 'nagano' }, name: 'Hakuba', width: 1280 },
]) {
  test(`the station directory at ${width}px links to observations and mobile histories without JavaScript (${name})`, async (t) => {
    const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width, height: 800 } });
    t.after(() => page.close());
    await serveData(page);
    const list = origin + prefix + '/stations?';
    await page.goto(list + new URLSearchParams(filters));
    await page.getByRole('searchbox').fill(name);
    await page.getByRole('searchbox').press('Enter');
    await page.waitForURL(list + new URLSearchParams({ q: name, ...filters }));
    const results = await checkDataTable(page, name);
    await results.getByRole('link', { name: new RegExp(name) }).click();
    const station = prefix + '/stations/48141';
    assert.equal(new URL(page.url()).pathname, station);
    const title = prefix
      ? 'Hakuba, Nagano – snow depth, 24-hour snowfall, precipitation, temperature, and wind'
      : '白馬（長野県）の積雪深・24時間降雪量、降水量、気温、風';
    assert.equal(await page.title(), title + ' | Powdercrawl');
    assert.equal(await page.getByRole('heading', { level: 1 }).textContent(), title);
    const description = await page.locator('.data-description').textContent();
    assert.equal(
      description,
      prefix
        ? `Latest observations (snow depth, snowfall over the past 24 hours, precipitation, temperature, and wind) and reporting-day aggregates at the Hakuba station (Nagano, elevation ${hakubaElevation} m).`
        : `白馬の観測所（長野県、標高${hakubaElevation} m）で記録した最新の観測値（積雪深、過去24時間の降雪量、降水量、気温、風）と対象日の集計値です。`,
    );
    assert.equal(await page.locator('meta[name="description"]').getAttribute('content'), description);
    const facts = page.locator('.data-facts');
    assert.deepEqual(await facts.locator('.reading-value').allTextContents(), ['47 cm', '0 cm', '4.5 mm']);
    assert.match(await facts.innerText(), prefix ? /quasi-normal, caution/ : /準正常値・注意/);
    assert.equal(await facts.locator('time').getAttribute('datetime'), jstTimestamp(hour));
    const latest = await checkDataTable(page, '47 cm');
    const headers = prefix
      ? ['Metric', 'Snow depth', '1-hour snowfall', '24-hour snowfall']
      : ['指標', '積雪深', '1時間降雪量', '24時間降雪量'];
    assert.deepEqual(await latest.getByRole('columnheader').allTextContents(), headers);
    const fields = prefix ? ['Value', 'Observed', 'Quality', 'Source'] : ['値', '観測時刻', '品質', 'データソース'];
    assert.deepEqual(await latest.getByRole('rowheader').allTextContents(), fields);
    const timestamps = latest
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: fields[1], exact: true }) });
    assert.equal(await timestamps.locator('time[datetime="' + jstTimestamp(hour) + '"]').count(), 3);
    const values = latest
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: fields[0], exact: true }) });
    assert.deepEqual(await values.getByRole('cell').allTextContents(), ['47 cm', '3 cm', '0 cm']);

    if (width === 320) {
      const location = page.getByRole('region', { name: '観測地点', exact: true });
      assert.ok(await location.evaluate((el) => el.scrollWidth > el.clientWidth));
      await location.press('ArrowRight');
      // Page-side animation callbacks are disabled with JavaScript. Poll from the test process.
      for (let i = 0; i < 30 && (await location.evaluate((el) => el.scrollLeft === 0)); i++) await delay(30);
      assert.ok(await location.evaluate((el) => el.scrollLeft > 0), 'ArrowRight scrolls the site details');
    }

    const main = page.getByRole('main');
    await page.setViewportSize({ width: 320, height: 800 });
    await main.locator('a[href$="/48141/daily"]').first().click();
    await main.locator('a[href$="?days=14"]').click();
    const daily = await checkDataTable(page, '55');
    const date = new Date(day + JST).toISOString().slice(0, 10);
    await checkHistory(page, daily, {
      count: 14,
      time: date,
      values: [55, 12, 9.5],
      source: dailySourceUrl('mxsnc', day),
      updated: [day + DAY + 60_000, day + DAY + 120_000],
    });
    await main
      .getByRole('link', { name: /Markdown/i })
      .first()
      .click();
    const dayLine = (await page.locator('body').innerText())
      .split('\n')
      .find((line) => line.startsWith('|') && line.includes(dailySourceUrl('mxsnc', day)));
    assert.ok(dayLine);
    for (const expected of ['55 cm', '12 cm', '9.5 mm', dailySourceUrl('mxsnc', day), '00:01 JST', '00:02 JST']) {
      assert.ok(dayLine.includes(expected), expected);
    }
    await page.goBack();
    await main.locator('a[href$="/48141/hourly"]').first().click();
    await main.locator('a[href$="?hours=24"]').first().click();
    const history = await checkDataTable(page, '47');
    assert.equal(new URL(page.url()).searchParams.get('hours'), '24');
    const hourlyHeaders = prefix
      ? [
          'Time (JST)',
          'Snow depth',
          '1-hour snowfall',
          '24-hour snowfall',
          '1-hour precipitation',
          '24-hour precipitation',
          'Air temperature',
          'Wind direction',
          'Wind speed',
          'Relative humidity',
          'Sunshine duration',
        ]
      : [
          '日時（JST）',
          '積雪深',
          '1時間降雪量',
          '24時間降雪量',
          '1時間降水量',
          '24時間降水量',
          '気温',
          '風向',
          '風速',
          '相対湿度',
          '日照時間',
        ];
    assert.deepEqual(await history.locator('thead th').allTextContents(), hourlyHeaders);
    assert.deepEqual(await history.getByRole('columnheader').allTextContents(), hourlyHeaders);
    const detailLabels = await history.locator('tbody tr').first().locator('dt').allTextContents();
    assert.deepEqual(detailLabels.slice(0, hourlyHeaders.length - 1), hourlyHeaders.slice(1));
    await checkHistory(page, history, {
      count: 24,
      time: jstTimestamp(hour),
      values: [47, 3, 0, 0.5, 4.5, 0, 0, 93, 0.1],
      source: sourceUrl('snc', hour),
      updated: [hour + 60_000, hour + 120_000, hour + 180_000, hour + 240_000],
    });
    const hourlyRegion = history.locator('xpath=..');
    assert.ok(await hourlyRegion.evaluate((el) => el.scrollWidth > el.clientWidth));
    await hourlyRegion.press('ArrowRight');
    for (let i = 0; i < 30 && (await hourlyRegion.evaluate((el) => el.scrollLeft === 0)); i++) await delay(30);
    assert.ok(await hourlyRegion.evaluate((el) => el.scrollLeft > 0), 'ArrowRight scrolls the hourly history');
    const translated = (prefix ? '' : '/en') + '/stations/48141/hourly';
    await clickHeaderLink(page, 'a[hreflang]');
    assert.equal(page.url(), origin + translated + '?hours=24');
    await checkDataTable(page, '47');
    await main
      .getByRole('link', { name: /Markdown/i })
      .first()
      .click();
    assert.equal(page.url(), origin + translated + '.md?hours=24');
    const markdown = await page.locator('body').innerText();
    assert.match(markdown, /47 cm/);
    assert.ok(markdown.split('\n|')[0].includes(origin + translated + '?hours=24'));
  });
}

test('national and regional rankings show real results and retain citation details on mobile without JavaScript', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 800 } });
  t.after(() => page.close());
  await serveData(page);
  await page.goto(origin + '/en/regions');
  const prefectures = await checkDataTable(page, 'Nagano', 'Prefectures');
  await prefectures.getByRole('link', { name: 'Nagano', exact: true }).click();
  const readings = await checkDataTable(page, '47 cm');
  const details = readings.locator('details').first();
  const source = details.getByRole('link', { includeHidden: true });
  assert.equal(await source.isVisible(), false);
  await details.locator('summary').press('Enter');
  assert.equal(await source.isVisible(), true);
  const main = page.getByRole('main');
  const ranking = '/regions/nagano/rankings/snowfall/24h';
  assert.ok(await main.locator('a[href="/en' + ranking + '"]').isVisible());
  await clickHeaderLink(page, 'a[href="/en/rankings"]');
  const preview = await checkDataTable(page, 'Sekiyama');
  const expected = [
    [1, '54816'],
    [1, '54841'],
    [3, '11061'],
    [4, '11076'],
    [5, '11121'],
    [6, '11016'],
    [7, '14163'],
    [8, '11176'],
    [9, '11276'],
    [10, '48031'],
    [10, '48141'],
  ];
  const rankedStations = (table: Locator) =>
    table.locator('tbody > tr').evaluateAll((rows) =>
      rows.map((row) => {
        const station = row.querySelector<HTMLAnchorElement>('th a[href*="/stations/"]')!;
        return [Number(row.querySelector('td')!.textContent), new URL(station.href).pathname.split('/').at(-1)];
      }),
    );
  assert.deepEqual(await rankedStations(preview), expected.slice(0, 10));
  const national = '/en/rankings/snowfall/24h';
  await main
    .locator('a[href="' + national + '"]')
    .first()
    .click();
  const full = await checkDataTable(page, 'Hakuba');
  assert.deepEqual(await rankedStations(full), expected);
  const limitTen = main.getByRole('navigation', { name: 'Results' }).getByRole('link', { name: '10', exact: true });
  await limitTen.click();
  assert.equal(page.url(), origin + national + '?limit=10');
  assert.equal(await limitTen.getAttribute('aria-current'), 'page');
  const topTen = await checkDataTable(page, 'Sekiyama');
  assert.deepEqual(await rankedStations(topTen), expected.slice(0, 10));
  const areas = main.locator('#areas');
  const areaLink = areas.locator('a[href="/en' + ranking + '"]');
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await clickHeaderLink(page, 'a[href="/en/rankings"]');
    const last = await preview.locator('tbody > tr').nth(9).boundingBox();
    const section = await areas.boundingBox();
    assert.ok(
      last && section && section.y >= last.y + last.height,
      'area selector follows all ten results at ' + width + 'px',
    );
    await areaLink.click();
    assert.equal(page.url(), origin + '/en' + ranking);
  }
  await main.locator('a[href$="?limit=100"]').click();
  assert.equal(page.url(), origin + '/en' + ranking + '?limit=100');
  const ranked = await checkDataTable(page, 'Hakuba');
  assert.deepEqual(await ranked.locator('tbody tr td:first-child').allTextContents(), ['1', '1']);
  const schema = JSON.parse(await page.locator('script[type="application/ld+json"]').innerText());
  assert.equal(schema['@type'], 'Dataset');
  assert.deepEqual(
    schema.variableMeasured.map((metric: { name: string }) => metric.name),
    ['24-hour snowfall'],
  );
  const row = ranked.getByRole('row').filter({ hasText: 'Hakuba' });
  assert.equal(await row.locator(':scope > th, :scope > td').count(), 3);
  assert.ok(
    await ranked.evaluate((el) => {
      const region = el.closest('[role="region"]');
      return el.getBoundingClientRect().right <= innerWidth && (!region || region.clientWidth >= region.scrollWidth);
    }),
    'rank, station and snowfall fit at 320px',
  );
  const amount = row.getByRole('button', { name: /0\s*cm/ });
  assert.match(await amount.innerText(), /0\s*cm/);
  assert.match(await row.innerText(), /caution|quasi-normal/i);
  const detail = page.locator('div[popover][id="' + (await amount.getAttribute('popovertarget')) + '"]');
  await amount.press('Enter');
  assert.ok(await detail.isVisible());
  assert.match(await detail.innerText(), /5.*quasi-normal/i);
  assert.equal(await main.locator('.data-facts time[datetime="' + jstTimestamp(hour) + '"]').count(), 1);
  const csv = sourceUrl('sndall', hour);
  assert.ok(await detail.locator('a[href="' + csv + '"]').isVisible());
  const published = jstTimestamp(hour + 120_000);
  assert.ok(await detail.locator('time[datetime="' + published + '"]').isVisible());
  await page.keyboard.press('Escape');
  await detail.waitFor({ state: 'hidden' });
  await clickHeaderLink(page, 'a[hreflang]');
  assert.equal(page.url(), origin + ranking + '?limit=100');
  await checkDataTable(page, '白馬');
  await main
    .getByRole('link', { name: /Markdown/i })
    .first()
    .click();
  assert.equal(page.url(), origin + ranking + '.md?limit=100');
  const md = await page.locator('body').innerText();
  assert.ok(md.split('\n|')[0].includes('](' + origin + ranking + '?limit=100)'));
  const hakuba = md.split('\n').find((line) => line.startsWith('|') && line.includes('/stations/48141'));
  assert.ok(hakuba);
  for (const needle of ['0 cm', '5 (準正常値・注意)', csv, '/regions/nagano', '長野県'])
    assert.ok(hakuba.includes(needle), needle);
});

test('station history titles and descriptions identify the site, measured elements and aggregation in both languages', async () => {
  for (const [path, jaTitle, enTitle, ja, en] of [
    [
      '/11001/hourly',
      '宗谷岬（北海道）の毎時観測値',
      'Soyamisaki, Hokkaido – hourly observations',
      `宗谷岬の観測所（北海道、標高${soyamisakiElevation} m）で記録した毎時の降水量、気温、風です。`,
      `Hourly observations at the Soyamisaki station (Hokkaido, elevation ${soyamisakiElevation} m) include precipitation, temperature, and wind.`,
    ],
    [
      '/11001/daily',
      '宗谷岬（北海道）の日別観測値',
      'Soyamisaki, Hokkaido – daily observations',
      `宗谷岬の観測所（北海道、標高${soyamisakiElevation} m）で記録した前日までの日降水量です。`,
      `Daily observations through yesterday at the Soyamisaki station (Hokkaido, elevation ${soyamisakiElevation} m) include daily precipitation.`,
    ],
    [
      '/48141/daily',
      '白馬（長野県）の日別観測値',
      'Hakuba, Nagano – daily observations',
      `白馬の観測所（長野県、標高${hakubaElevation} m）で記録した前日までの日最深積雪、24時間降雪量の日最大値、日降水量です。`,
      `Daily observations through yesterday at the Hakuba station (Nagano, elevation ${hakubaElevation} m) include daily maximum snow depth, peak 24-hour snowfall, and daily precipitation.`,
    ],
    [
      '/48141/statistics',
      '白馬（長野県）の積雪深の期間統計',
      'Hakuba, Nagano – snow depth statistics',
      `白馬の観測所（長野県、標高${hakubaElevation} m）における指定期間の積雪深の最小値・最大値・平均値です。気象庁の品質コードが8または5の毎時観測値から算出しています。`,
      `Minimum, maximum, and mean snow depth at the Hakuba station (Nagano, elevation ${hakubaElevation} m) during the requested period, calculated from hourly readings with JMA quality code 8 or 5.`,
    ],
  ]) {
    for (const [prefix, title, description] of [
      ['', jaTitle, ja],
      ['/en', enTitle, en],
    ]) {
      const url = origin + prefix + '/stations' + path;
      const html = await (await app.request(url, {}, { DB: db })).text();
      assert.ok(html.includes('<title>' + title + ' | Powdercrawl</title>'), url);
      assert.ok(html.includes('<meta name="description" content="' + description + '">'), url);
      const md = await (await app.request(url + '.md', {}, { DB: db })).text();
      assert.equal(md.split('\n')[0], '# ' + title);
      assert.equal(md.split('\n')[2], description);
    }
  }
});

test('precipitation stations show their own readings and applicable history tabs in HTML and Markdown', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 800 } });
  t.after(() => page.close());
  await serveData(page);
  for (const prefix of ['', '/en']) {
    await page.goto(origin + prefix + '/stations/11001');
    const description = await page.locator('.data-description').textContent();
    assert.equal(await page.locator('meta[name="description"]').getAttribute('content'), description);
    assert.equal(
      description,
      prefix
        ? `Latest observations (precipitation, temperature, and wind) and reporting-day aggregates at the Soyamisaki station (Hokkaido, elevation ${soyamisakiElevation} m).`
        : `宗谷岬の観測所（北海道、標高${soyamisakiElevation} m）で記録した最新の観測値（降水量、気温、風）と対象日の集計値です。`,
    );
    const path = prefix + '/stations/12066';
    for (const [view, expected] of [
      ['', '4.5 mm'],
      ['/hourly?hours=1', '0 mm'],
      ['/daily?days=1', '9.5 mm'],
    ]) {
      await page.goto(origin + path + view);
      const main = page.getByRole('main');
      const table = await checkDataTable(page, expected);
      assert.equal(await main.locator('a[href*="/12066/statistics"]').count(), 0);
      assert.doesNotMatch(await table.innerText(), /降雪量|snowfall|積雪深|snow depth/i);
      const variables = JSON.parse(
        await page.locator('script[type="application/ld+json"]').innerText(),
      ).variableMeasured;
      assert.ok(variables.length && variables.every((v: { unitText: string }) => v.unitText === 'mm'));
      await main
        .getByRole('link', { name: /Markdown/i })
        .first()
        .click();
      assert.ok((await page.locator('body').innerText()).includes(expected));
    }
    assert.equal((await page.goto(origin + path + '/statistics'))?.status(), 404);
  }
});

test('station weather shows hourly measurements and reporting-day extremes in both languages and formats', async (t) => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 800 } });
  t.after(() => page.close());
  await serveData(page);
  for (const prefix of ['', '/en']) {
    const weatherPath = origin + prefix + '/stations/48141';
    const heading = (ja: string, en: string) => (prefix ? en : ja);
    await page.goto(weatherPath);
    const wind = page.getByRole('region', { name: heading('風', 'Wind'), exact: true });
    assert.ok(await wind.isVisible());
    assert.ok((await wind.innerText()).includes(heading('静穏', 'calm')));
    const gust = wind
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: heading('最大瞬間風速', 'Maximum gust') }) });
    for (const text of ['5.2 m/s', '01:26 JST', heading('北北西', 'NNW'), '5 ('])
      assert.ok((await gust.innerText()).includes(text), text);
    assert.ok(await gust.locator('a[href="' + sourceUrl('gust', hour) + '"]').isVisible());
    const latest = await (await app.request(weatherPath + '.md', {}, { DB: db })).text();
    assert.ok(latest.includes('0 °C') && latest.includes('-4.1 °C') && latest.includes('5.2 m/s'));
    await page.goto(weatherPath + '/hourly?hours=1');
    await page.locator('button[popovertarget^="history-"]').first().click();
    const details = page.getByRole('dialog');
    for (const text of ['0 °C', '0 m/s', '5.2 m/s', heading('静穏', 'calm'), heading('北北西', 'NNW')]) {
      assert.ok((await details.innerText()).includes(text), text);
    }
    const history = await (await app.request(weatherPath + '/hourly.md?hours=1', {}, { DB: db })).text();
    assert.ok(history.includes(sourceUrl('gust', hour)) && history.includes('0 °C'));
    const fuji = origin + prefix + '/stations/50066';
    await page.goto(fuji);
    const temp = page.getByRole('region', { name: heading('気温', 'Temperature'), exact: true });
    assert.ok((await temp.innerText()).includes('-2.1 °C'));
    assert.equal(await page.getByRole('main').locator('a[href$="/50066/daily"]').count(), 0);
    assert.equal((await page.goto(fuji + '/daily'))?.status(), 404);
  }
});
