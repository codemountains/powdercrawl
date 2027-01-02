import assert from 'node:assert/strict';
import test from 'node:test';
import type { Metric, SnowData } from '@powdercrawl/snow-data/query';
import { jstTimestamp } from '@powdercrawl/snow-data/query/hourly-time';
import { createWebApp } from '../../apps/worker/src/web';
import { cacheable, cacheQuery } from '../../apps/worker/src/web/cache';
import { discovery } from '../../apps/worker/src/web/discovery';
import { preferredFormat } from '../../apps/worker/src/web/http';
import { link, localPath } from '../../apps/worker/src/web/model';
import { guidePaths } from '../../apps/worker/src/web/pages/guide';
import { escapeHtml } from '../../apps/worker/src/web/render/html';
import { renderPage } from '../../apps/worker/src/web/render/page';

const origin = 'https://powder.example';
const app = createWebApp();
const get = (path: string, headers: Record<string, string> = {}) => app.request(origin + path, { headers }, { DB: {} });
const station = {
  elements: ['snow_depth'],
  id: '48141',
  name: '白馬',
  nameEn: 'Hakuba',
  kana: 'ハクバ',
  address: '白馬村',
  prefecture: '長野県',
  prefectureId: 'nagano',
  region: '中部地方',
  regionId: 'chubu',
  latitude: 36.7,
  longitude: 137.86,
  elevation: 703,
  url: origin + '/stations/48141',
};

function structuredData(html: string) {
  const json = html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)?.[1];
  assert.ok(json, 'JSON-LD script');
  const data = JSON.parse(json);
  // Search Console rejects a Dataset whose description is outside 50 to 5,000 characters.
  if (data['@type'] === 'Dataset') {
    assert.ok(data.description.length >= 50 && data.description.length <= 5000, data.description);
    assert.match(data.license, /^https:\/\/[^/]+(\/en)?\/terms#reuse$/);
  }
  return data;
}

test('staging excludes pages from search while allowing crawlers to read their headers', async () => {
  for (const NOINDEX of [true, false]) {
    const request = (path: string, init?: RequestInit) => app.request(origin + path, init, { DB: {}, NOINDEX });
    for (const path of ['/', '/en', '/methodology', '/robots.txt']) {
      const response = await request(path);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('x-robots-tag'), NOINDEX ? 'noindex, follow' : null);
      if (path === '/robots.txt') {
        const robots = await response.text();
        assert.match(robots, /^Content-Signal: search=yes, ai-input=yes, ai-train=yes$/m);
        const groups = robots.split('\n\n').map((group) => {
          const lines = group.split('\n').map((line) => line.split(': '));
          return {
            agents: lines.filter(([key]) => key === 'User-agent').map(([, value]) => value!.toLowerCase()),
            lines,
          };
        });
        const rulesFor = (agent: string) =>
          (groups.find((group) => group.agents.includes(agent.toLowerCase())) ??
            groups.find((group) => group.agents.includes('*')))!.lines
            .filter(([key]) => key === 'Allow' || key === 'Disallow')
            .map((line) => line.join(': '));
        for (const agent of ['SemrushBot', 'DataForSeoBot', 'MJ12bot', 'SERankingBacklinksBot'])
          assert.deepEqual(rulesFor(agent), ['Disallow: /']);
        for (const agent of [
          '*',
          'Googlebot',
          'Applebot',
          'AhrefsBot',
          'ClaudeBot',
          'GPTBot',
          'OAI-SearchBot',
          'Reflectionbot',
          'meta-externalagent',
          'meta-webindexer',
        ]) {
          assert.deepEqual(rulesFor(agent), [
            'Allow: /',
            'Disallow: /forecast',
            'Disallow: /ja/forecast',
            'Disallow: /en/forecast',
          ]);
        }
      }
    }
    const revalidated = await request('/', { headers: { 'If-None-Match': '*' } });
    assert.equal(revalidated.status, 304);
    assert.equal(revalidated.headers.get('x-robots-tag'), NOINDEX ? 'noindex, follow' : null);
    assert.equal((await request('/en/.md')).headers.get('x-robots-tag'), 'noindex, follow');
  }
});

test('content negotiation respects media specificity, quality and the md suffix', async () => {
  for (const [accept, format] of [
    ['*/*', 'html'],
    ['text/html;q=.1, text/markdown', 'markdown'],
    ['text/markdown;q=0, text/*', 'html'],
    ['text/html;q=0, */*', 'markdown'],
    ['application/json', null],
    ['text/markdown, text/html', 'markdown'],
  ] as const)
    assert.equal(preferredFormat(accept), format);

  const md = await get('/en/docs/mcp.md', { accept: 'text/html' });
  assert.equal(md.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.equal(md.headers.get('vary'), 'Accept');
  assert.equal(md.headers.get('content-language'), 'en');
  assert.match(await md.text(), /https:\/\/powder.example\/mcp/);
  assert.equal((await get('/docs', { accept: 'application/json' })).status, 406);
});

test('static pages, bilingual navigation, metadata, HEAD and conditional GET', async () => {
  for (const path of guidePaths) {
    for (const prefix of ['', '/en']) {
      const response = await get(prefix + path);
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.match(body, /application\/ld\+json/);
      assert.match(body, /hreflang="en"/);
      assert.match(body, /<link rel="canonical"/);
      assert.ok(body.includes(`<meta property="og:image" content="${origin}/powdercrawl-og.png">`));
      assert.ok(body.includes(`<meta name="twitter:image" content="${origin}/powdercrawl-og.png">`));
      assert.match(body, /<meta name="twitter:card" content="summary_large_image">/);
      assert.match(body, /<main\b[^>]*\bid="main"/);
      assert.ok(body.includes('<link rel="apple-touch-icon" href="/apple-touch-icon.png">'));
      assert.equal(response.headers.get('Content-Security-Policy'), "frame-ancestors 'none'");
    }
  }
  assert.equal((await get('/en/unknown')).headers.get('Content-Security-Policy'), "frame-ancestors 'none'");
  const html = await get('/docs');
  const tag = html.headers.get('ETag')!;
  assert.equal((await get('/docs', { 'If-None-Match': 'W/' + tag })).status, 304);
  assert.equal((await get('/docs', { accept: 'text/markdown', 'If-None-Match': tag })).status, 200);
  assert.equal((await get('/en/docs', { 'If-None-Match': tag })).status, 200);
  const head = await app.request(origin + '/docs', { method: 'HEAD' }, { DB: {} });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await get('/en/unknown')).status, 404);
  assert.equal((await get('/stations/48141/hourly?hours=337')).status, 400);
  assert.equal((await get('/stations/48141/daily?days=31')).status, 400);
  assert.equal((await get('/rankings/snowfall/24h?limit=0')).status, 400);
  const canonical = await get('/en/rankings/snowfall/24h.md?region=nagano&limit=100');
  assert.equal(canonical.status, 308);
  assert.equal(canonical.headers.get('location'), origin + '/en/regions/nagano/rankings/snowfall/24h.md?limit=100');
});

test('404 language and format links keep the request origin for paths with repeated slashes', async () => {
  const path = '//unlisted/page';
  const query = '?q=snow';
  for (const prefix of ['', '/en']) {
    const pageUrl = origin + prefix + path;
    const response = await get(prefix + path + query);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const html = await response.text();
    const href = (pattern: RegExp) => {
      const value = html.match(pattern)?.[1];
      assert.ok(value, String(pattern));
      return new URL(value, pageUrl).href;
    };
    const otherPrefix = prefix ? '' : '/en';
    assert.equal(href(/<a class="site-language"[^>]* href="([^"]+)"/), origin + otherPrefix + path + query);
    assert.equal(href(/<link rel="alternate" type="text\/markdown" href="([^"]+)"/), pageUrl + '.md' + query);
    assert.equal(href(/<a href="([^"]+)">[^<]*(?:（Markdown）| \(Markdown\))<\/a>/), pageUrl + '.md' + query);
    // Pages without data close with the Markdown link too, like data pages.
    assert.ok(html.indexOf('class="data-format"') > html.indexOf('class="data-sections"'));
    assert.equal(href(/<link rel="canonical" href="([^"]+)"/), pageUrl);
    assert.equal(structuredData(html).url, pageUrl);

    const markdown = await get(prefix + path + '.md' + query);
    assert.equal(markdown.status, 404);
    assert.equal(markdown.headers.get('Cache-Control'), 'no-store');
    const title = prefix ? 'Page not found' : 'ページが見つかりません';
    assert.ok(
      (await markdown.text()).includes(
        (prefix ? 'Page URL: [' : 'このページのURL：[') + title + '](' + pageUrl + query + ')',
      ),
    );
  }
});

test('every HTML page renders the landing page header and footer', async () => {
  const chrome = (html: string) =>
    ['header', 'footer'].map((tag) => html.match(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`))?.[0]);
  for (const prefix of ['', '/en']) {
    const [header, footer] = chrome(await (await get(prefix || '/')).text());
    assert.ok(header && !header.includes('github.com'));
    assert.ok(footer?.includes('https://github.com/codemountains/powdercrawl'));
    for (const path of [
      ...guidePaths.filter((path) => path !== '/'),
      '/unknown-page',
      '/stations/48141/hourly?hours=337',
    ]) {
      const html = await (await get(prefix + path)).text();
      const alternate = escapeHtml((prefix ? '' : '/en') + path);
      const [pageHeader, pageFooter] = chrome(html);
      assert.deepEqual(
        [pageHeader?.replace(/ aria-current="[a-z]+"/g, ''), pageFooter],
        [header!.replace(/(hreflang="[a-z]+" href=")[^"]*/g, '$1' + alternate), footer],
        prefix + path,
      );
      assert.ok(html.includes('<link rel="stylesheet" href="/site-header.css">'));
    }
  }
});

test('the footer opens the policies and contact section in both languages and formats without a database', async () => {
  for (const prefix of ['', '/en']) {
    const home = await (await get(prefix || '/')).text();
    const footer = home.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/)?.[1];
    assert.ok(footer);
    const links = new Map(
      Array.from(footer.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g), ([, href, label]) => [
        label!.replace(/<[^>]*>/g, ''),
        href,
      ]),
    );
    const contact = links.get(prefix ? 'Contact' : 'お問い合わせ');
    assert.equal(contact, prefix + '/privacy#contact');
    assert.equal(links.get(prefix ? 'Status' : 'ステータス'), 'https://status.powdercrawl.com/');
    // The status page lives on another site, so it opens in a new tab.
    assert.ok(footer.includes('<a href="https://status.powdercrawl.com/" target="_blank" rel="noopener">'));
    for (const [path, title, source] of [
      ['/terms', prefix ? 'Terms of Use' : '利用規約', 'jma.go.jp'],
      ['/privacy', prefix ? 'Privacy Policy' : 'プライバシーポリシー', 'cloudflare.com'],
    ]) {
      const href = links.get(title);
      assert.equal(href, prefix + path);
      for (const extension of ['', '.md']) {
        const response = await get(href + extension);
        assert.equal(response.status, 200);
        const body = await response.text();
        assert.ok(body.includes(extension ? '# ' + title + '\n' : '<h1>' + title + '</h1>'));
        // Each policy cites the source it depends on: JMA's terms for the data, Cloudflare for processing.
        const urls = Array.from(
          body.matchAll(extension ? /\]\((https:\/\/[^)]+)\)/g : /href="(https:\/\/[^"]+)"/g),
          ([, url]) => new URL(url).hostname,
        );
        assert.ok(
          urls.some((host) => host === source || host.endsWith('.' + source)),
          href + extension,
        );
        assert.ok(urls.includes('open-meteo.com'), href + extension);
        if (path === '/terms') assert.ok(urls.includes('creativecommons.org'), href + extension);
        if (path === '/privacy') {
          assert.match(body, prefix ? /sends the coordinates, optional elevation/ : /緯度・経度、標高（指定時）/);
          assert.match(body, prefix ? /grid coordinates and elevation returned by Open-Meteo/ : /返した格子座標と標高/);
          const address = 'contact@powdercrawl.com';
          if (extension) {
            assert.ok(body.includes(`[${address}](mailto:${address})`));
          } else {
            const section = body.match(/<section\b[^>]*\bid="contact"[^>]*>([\s\S]*?)<\/section>/)?.[1];
            assert.ok(section?.includes(`href="mailto:${address}">${address}</a>`));
          }
        }
      }
    }
  }
});

test('both MCP guides link to the skill in llms.txt and show how to request cloud cover', async () => {
  const path = '/agent-onboarding/SKILL.md';
  const markdownTarget = '](' + origin + path + ')';
  const llms = await (await get('/llms.txt')).text();
  assert.ok(llms.includes(markdownTarget));
  assert.match(llms, /get_weather_forecast/);
  for (const guide of ['/docs/mcp', '/en/docs/mcp']) {
    const html = await (await get(guide)).text();
    assert.ok(html.includes('href="' + path + '"'));
    const markdown = await (await get(guide + '.md')).text();
    assert.ok(markdown.includes(markdownTarget));
    assert.match(html, /get_weather_forecast/);
    assert.ok(markdown.includes('get\\_weather\\_forecast'));
    for (const key of ['cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high']) {
      assert.ok(html.includes(key));
      assert.ok(markdown.includes(key.replaceAll('_', '\\_')));
    }
  }
});

test('the RFC 9727 API catalog lists the MCP endpoint with its description, guides and status', async () => {
  for (const accept of ['application/linkset+json', 'application/json', 'text/html', '*/*']) {
    const response = await get('/.well-known/api-catalog', { accept });
    assert.equal(response.status, 200, accept);
    assert.equal(
      response.headers.get('content-type'),
      'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
    );
    const { linkset } = await response.json();
    assert.deepEqual(linkset, [
      {
        anchor: origin + '/mcp',
        'service-desc': [{ href: origin + '/agent-onboarding/SKILL.md', type: 'text/markdown' }],
        'service-doc': [
          { href: origin + '/en/docs/mcp', type: 'text/html', hreflang: ['en'] },
          { href: origin + '/docs/mcp', type: 'text/html', hreflang: ['ja'] },
        ],
        'service-meta': [{ href: origin + '/mcp/server-card', type: 'application/mcp-server-card+json' }],
        status: [{ href: 'https://status.powdercrawl.com/', type: 'text/html' }],
      },
    ]);
    for (const { href } of [...linkset[0]['service-doc'], ...linkset[0]['service-meta']]) {
      assert.equal((await get(new URL(href).pathname)).status, 200);
    }
  }
  const head = await app.request(origin + '/.well-known/api-catalog', { method: 'HEAD' }, { DB: {} });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('link'), '<' + origin + '/.well-known/api-catalog>; rel="api-catalog"');
  assert.equal(await head.text(), '');
});

test('the MCP Server Card describes the endpoint in the SEP-2127 shape and the SEP-1649 draft shape', async () => {
  const endpoint = origin + '/mcp';
  for (const path of ['/mcp/server-card', '/.well-known/mcp/server-card.json']) {
    const response = await get(path, { origin: 'https://client.example' });
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('cache-control'), 'public, max-age=3600');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('access-control-expose-headers'), 'ETag');
    const card = await response.json();
    // The v1 schema requires these four, with this name pattern and description length.
    assert.equal(card.$schema, 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json');
    assert.match(card.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    assert.equal(card.version, card.serverInfo.version);
    assert.ok(card.description.length <= 100);
    assert.deepEqual(
      card.remotes.map(({ type, url }: { type: string; url: string }) => ({ type, url })),
      [{ type: 'streamable-http', url: endpoint }],
    );
    assert.deepEqual(card.transport, { type: 'streamable-http', endpoint });
    assert.equal((await get(new URL(card.websiteUrl).pathname)).status, 200);
  }
  const accept = 'application/mcp-server-card+json';
  const typed = await get('/mcp/server-card', { accept });
  assert.equal(typed.headers.get('content-type'), accept);
  const etag = typed.headers.get('etag') ?? '';
  assert.notEqual(etag, (await get('/mcp/server-card')).headers.get('etag'));
  assert.equal((await get('/mcp/server-card', { accept, 'if-none-match': etag })).status, 304);
  const preflight = await app.request(
    origin + '/.well-known/mcp/server-card.json',
    {
      method: 'OPTIONS',
      headers: {
        origin: 'https://client.example',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'if-none-match',
      },
    },
    { DB: {} },
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /If-None-Match/);
});

test('the ARD manifest lists the MCP Server Card at a URL that serves the declared type', async () => {
  for (const path of ['/.well-known/ard.json', '/.well-known/ai-catalog.json']) {
    const response = await get(path, { origin: 'https://client.example' });
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    const typed = await get(path, { accept: 'application/ai-catalog+json' });
    assert.equal(typed.headers.get('content-type'), 'application/ai-catalog+json');
    const catalog = await response.json();
    assert.deepEqual(await typed.json(), catalog);
    assert.equal(catalog.specVersion, '0.9');
    assert.deepEqual(catalog.host, {
      displayName: 'Powdercrawl',
      identifier: 'powdercrawl.com',
      documentationUrl: origin + '/en/docs/mcp',
    });
    assert.equal((await get(new URL(catalog.host.documentationUrl).pathname)).status, 200);
    assert.equal(catalog.entries.length, 1);
    for (const entry of catalog.entries) {
      assert.match(entry.identifier, /^urn:air:powdercrawl\.com:[^:]+(:[^:]+)?$/);
      assert.ok('url' in entry !== 'data' in entry, 'exactly one of url or data');
      assert.ok(entry.representativeQueries.length >= 2 && entry.representativeQueries.length <= 5);
      const card = await get(new URL(entry.url).pathname, { accept: entry.type });
      assert.equal(card.status, 200);
      assert.equal(card.headers.get('content-type'), entry.type);
      // ARD requires displayName; it must not drift from the name the card carries.
      assert.equal(entry.displayName, (await card.json()).title);
    }
  }
});

test('methodology separates observations, calculations and forecasts in both formats', async () => {
  for (const prefix of ['', '/en']) {
    for (const extension of ['', '.md']) {
      const response = await get(prefix + '/methodology' + extension);
      assert.equal(response.status, 200);
      const body = await response.text();
      const chapters = body.split(extension ? /^## .+$/m : /<h2>[^<]+<\/h2>/);
      assert.equal(chapters.length, 6, prefix + '/methodology' + extension);
      const [, official, service, satellite, weatherMap, forecasts] = chapters;
      assert.match(weatherMap, /MSM/);
      assert.match(weatherMap, /snowfall water equivalent|降雪水量/i);
      assert.match(satellite, /VJ110A1F/);
      assert.match(satellite, /Cloud\\?_Persistence/);
      assert.match(satellite, /10\.5067\/2YJ7GZPW2NNB/);
      const subheading = extension ? /^### /m : /<h3>/;
      assert.match(official, subheading);
      assert.match(service, subheading);
      assert.match(official, /csv_dl_readme\.html/);
      assert.doesNotMatch(service, /csv_dl_readme\.html/);
      assert.match(forecasts, /Open-Meteo/);
      assert.match(forecasts, prefix ? /grid location/ : /格子座標/);
      assert.match(forecasts, prefix ? /Total cloud cover/ : /総雲量/);
      assert.match(forecasts, /3[–〜]8 km/);
      assert.ok(forecasts.includes('https://creativecommons.org/licenses/by/4.0/'));
    }
  }
});

test('both landing pages expose the headline, title, localized station search and discovery links', async () => {
  for (const prefix of ['', '/en']) {
    const home = prefix || '/';
    const html = await (await get(home)).text();
    assert.match(html, /<title>[^<]+<\/title>/);
    // The headline is English on both pages, so screen readers need its language.
    assert.match(html, /<h1 lang="en">[\s\S]+?<\/h1>/);
    const website = structuredData(html);
    assert.equal(website['@type'], 'WebSite');
    assert.equal(website.name, 'Powdercrawl');
    assert.ok(website.description);
    assert.ok(html.includes('<meta name="description" content="' + website.description + '">'));
    assert.ok(html.includes('<meta property="og:description" content="' + website.description + '">'));
    const trigger = html.match(/<button\b[^>]*\bpopovertarget="([^"]+)"[^>]*>[\s\S]*?<\/button>/);
    const popupId = trigger?.[1];
    assert.ok(popupId, 'connection dropdown on ' + home);
    const options = html.match(/<ul\b[^>]*\bpopover="auto"[^>]*>[\s\S]*?<\/ul>/)?.[0];
    assert.ok(options?.includes('id="' + popupId + '"'));
    const logos = [...trigger[0].matchAll(/<img\b[^>]*>/g)].map(([img]) => img);
    assert.ok(logos.length > 0);
    for (const img of logos) assert.match(img, /\balt="[^"]+"/, img);
    assert.doesNotMatch(options, /<a\b|\bonclick=/);
    const buttons = options.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    assert.deepEqual(
      buttons.map((button) => button.match(/\bid="([^"]+)"/)?.[1]),
      ['agent-setup'],
    );
    for (const button of buttons) {
      assert.match(button, /<svg\b[^>]*aria-hidden="true"/);
      assert.doesNotMatch(button, /\bdisabled\b/);
    }
    const form = html
      .match(/<form\b[^>]*>[\s\S]*?<\/form>/g)
      ?.find((markup) => markup.slice(0, markup.indexOf('>')).includes('action="' + prefix + '/stations"'));
    assert.ok(form, 'station search on ' + home);
    assert.match(form, /method="get"/i);
    assert.match(form, /<input\b[^>]*\bname="q"/);
    assert.match(html, /<button\b[^>]*\btype="submit" form="station-search"/);
    const targets = [...html.matchAll(/<input type="radio" name="target" value="([^"]+)"/g)].map(([, value]) => value);
    assert.deepEqual(targets, ['station', 'ski_resort', 'mountain']);
    for (const [id, kind] of [
      ['mountain', 'mountain'],
      ['ski-resort', 'ski_resort'],
    ]) {
      const placeForm = html.match(new RegExp('<form id="' + id + '-search"[^>]*>[\\s\\S]*?</form>'))?.[0];
      assert.ok(placeForm?.includes('method="get" action="' + prefix + '/observations/nearby-snow"'));
      assert.match(placeForm, new RegExp('<input\\b[^>]*\\bid="' + id + '-query" name="q"'));
      assert.ok(placeForm.includes('<input type="hidden" name="kind" value="' + kind + '">'));
      assert.match(html, new RegExp('<button\\b[^>]*\\btype="submit" form="' + id + '-search"'));
    }
    // Connecting an agent comes first: the search has its own section after USE CASES, not in the hero.
    const sectionStart = (className: string) => html.search(new RegExp('<section\\b[^>]*class="' + className + '"'));
    const sections = ['getting-started', 'chat-stage', 'station-finder', 'home-faq'].map(sectionStart);
    assert.ok(
      sections[0] >= 0 && sections.every((start, i) => i === 0 || sections[i - 1] < start),
      'section order on ' + home,
    );
    const [, useCases, stationFinder, faq] = sections;
    const race = html.slice(html.indexOf('</section>', useCases), stationFinder);
    assert.match(race, /^<\/section>\s*<div class="depth-race" data-nosnippet lang="en">/);
    assert.ok(race.includes('<small class="sample-label" id="depth-sample">SAMPLE DATA</small>'));
    const raceText = race.replace(/<[^>]+>/g, ' ');
    assert.match(raceText, /Snow depth \(cm\)/);
    assert.match(raceText, /Nozawa Onsen/);
    assert.match(raceText, /\d+\s*cm\b/);
    const formStart = html.indexOf(form);
    assert.ok(stationFinder < formStart && formStart < faq, 'the station search sits in its own section');
    // Each section below the hero is named by a labelled heading.
    for (const id of ['getting-started-heading', 'chat-heading', 'station-finder-heading']) {
      assert.match(html, new RegExp('<section\\b[^>]*aria-labelledby="' + id + '"'));
      assert.match(html, new RegExp('<h2 id="' + id + '" class="section-heading" lang="en">'));
    }
    const markdown = await (await get(prefix + '/.md')).text();
    const headings = ['GETTING STARTED', 'USE CASES', 'SNOW SEARCH', 'FAQ'].map((heading) =>
      markdown.indexOf('\n## ' + heading + '\n'),
    );
    assert.ok(
      headings[0] >= 0 && headings.every((start, i) => i === 0 || headings[i - 1] < start),
      'Markdown section order',
    );
    assert.ok(markdown.slice(headings[2], headings[3]).includes('](' + origin + prefix + '/stations)'));
    assert.ok(markdown.slice(headings[2], headings[3]).includes('](' + origin + prefix + '/observations/nearby-snow)'));

    for (const path of ['/stations', '/regions']) assert.ok(html.includes('href="' + prefix + path + '"'));
  }
});

test('connection menus and usage guides omit invalid URLs and only use the Muse URL for the page language', async () => {
  const chatgpt = 'https://chatgpt.example/plugins/powdercrawl';
  const claude = 'https://claude.example/connectors/powdercrawl';
  const museJa = 'https://muse.example/?prompt=%E9%9B%AA&from=menu';
  const museEn = 'https://muse.example/?prompt=fresh%20snow&from=menu';
  const labels: Record<string, string> = {
    [chatgpt]: 'ChatGPT プラグインを追加する',
    [claude]: 'Claude コネクタを追加する',
    [museJa]: 'Muse でセットアップする',
  };
  const englishLabels: Record<string, string> = {
    [chatgpt]: 'Add the ChatGPT plugin',
    [claude]: 'Add the Claude connector',
    [museEn]: 'Set up in Muse',
  };
  const cases = [
    {
      vars: { CHATGPT_URL: chatgpt, CLAUDE_URL: claude, MUSE_URL_JA: museJa, MUSE_URL_EN: museEn },
      ja: [chatgpt, claude, museJa],
      en: [chatgpt, claude, museEn],
    },
    {
      vars: { CHATGPT_URL: chatgpt, CLAUDE_URL: '/connector', MUSE_URL_JA: museJa },
      ja: [chatgpt, museJa],
      en: [chatgpt],
    },
    {
      vars: {
        CHATGPT_URL: 'javascript:void(0)',
        CLAUDE_URL: claude,
        MUSE_URL_JA: 'http://muse.example',
        MUSE_URL_EN: museEn,
      },
      ja: [claude],
      en: [claude, museEn],
    },
  ];
  for (const { vars, ja, en } of cases) {
    for (const [path, expected] of [
      ['/', ja],
      ['/en', en],
    ] as const) {
      const response = await app.request(origin + path, {}, { DB: {}, ...vars });
      assert.equal(response.status, 200);
      const menu = (await response.text()).match(/<ul\b[^>]*id="connect-options"[^>]*>([\s\S]*?)<\/ul>/)?.[1];
      assert.ok(menu);
      const hrefs = [...menu.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)].map((match) => match[1]);
      assert.deepEqual(hrefs, expected.map(escapeHtml));
    }
    // The usage guide links straight to the same clients.
    for (const [path, expected, titles] of [
      ['/docs', ja, labels],
      ['/en/docs', en, englishLabels],
    ] as const) {
      const response = await app.request(origin + path, {}, { DB: {}, ...vars });
      assert.equal(response.status, 200);
      const section = (await response.text()).match(/<section><h3>ChatGPT[\s\S]*?<\/section>/)?.[0];
      assert.ok(section, 'client section on ' + path);
      const links = [...section.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)];
      assert.deepEqual(
        links.map(([, href, html]) => [href, html.replace(/<[^>]+>/g, '').trim()]),
        expected.map((href) => [escapeHtml(href), titles[href]]),
      );
    }
  }
});

test('the usage guide shows the home page prompt as a copyable card in HTML and a code block in Markdown', async () => {
  const skill = origin + '/agent-onboarding/SKILL.md';
  for (const [prefix, title, instruction] of [
    ['', 'Powdercrawl の使い方', '次の手順書を読み、記載の手順に従ってください。'],
    ['/en', 'Using Powdercrawl', 'Read the guide below and follow its instructions.'],
  ] as const) {
    const prompt = instruction + '\n' + skill;
    const docs = await (await get(prefix + '/docs')).text();
    assert.ok(docs.includes('<h1>' + title + '</h1>'));
    // The same prompt the home page copies.
    const cards = [...docs.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g)].map((match) => match[1]);
    assert.deepEqual(cards, [escapeHtml(prompt)]);
    const home = await (await get(prefix || '/')).text();
    assert.ok(home.includes(escapeHtml(prompt)));
    assert.equal(docs.match(/<button class="prompt-copy" type="button"[^>]*hidden>/g)?.length, 1);
    for (const asset of ['<link rel="stylesheet" href="/connect.css">', '<script defer src="/connect.js"></script>']) {
      assert.ok(docs.includes(asset), asset);
    }
    const markdown = await (await get(prefix + '/docs.md')).text();
    const list = docs.match(/<ul class="questions"[^>]*>(.*?)<\/ul>/)?.[1];
    assert.ok(list);
    assert.doesNotMatch(list, /<button|[「」“”]/);
    const questions = [...list.matchAll(/<li>(.*?)<\/li>/g)].map((match) => match[1]);
    assert.equal(questions.length, 8);
    assert.ok(questions.some((question) => question.includes('白馬岳')));
    assert.ok(questions.some((question) => question.includes(prefix ? 'forecast' : '予報')));
    assert.ok(markdown.includes(questions.map((question) => '- ' + question).join('\n')));
    assert.ok(markdown.includes('\n```text\n' + prompt + '\n```\n'));
  }
  // This page has nothing to copy or search, so it skips the shared assets.
  assert.doesNotMatch(await (await get('/methodology')).text(), /(connect|search)\.(css|js)/);
});

test('the header marks the page or section on view in the desktop and mobile navigation', async () => {
  for (const prefix of ['', '/en']) {
    for (const [path, route, current] of [
      ['/ski-resorts', '/ski-resorts', 'page'],
      ['/mountains', '/mountains', 'page'],
      ['/mountains/nagano', '/mountains', 'true'],
      ['/stations/48141/hourly?hours=337', '/stations', 'true'],
      ['/docs', '/docs', 'page'],
      ['/docs/mcp', '/docs', 'true'],
      // Regional and time-window rankings live under other paths but belong with the rankings.
      ['/regions/nagano/rankings/snowfall/24h?limit=0', '/rankings#areas', 'true'],
      ['/observations/snowfall-totals?from_jst=never&to_jst=never', '/observations/snowfall-totals', 'page'],
      ['/', undefined, undefined],
      ['/unknown-page', undefined, undefined],
    ] as const) {
      const html = await (await get(localPath(path, prefix ? 'en' : 'ja'))).text();
      const header = html.match(/<header\b[\s\S]*?<\/header>/)?.[0] ?? '';
      const marked = Array.from(header.matchAll(/<a href="([^"]*)" aria-current="([^"]*)"/g), ([, ...mark]) => mark);
      assert.deepEqual(marked, route ? Array(2).fill([prefix + route, current]) : [], prefix + path);
    }
  }
});

test('the header groups rankings, local snow and weather before the direct links', async () => {
  for (const prefix of ['', '/en']) {
    const html = await (await get(prefix || '/')).text();
    const groups = [
      ['/rankings', '/observations/snowfall-totals', '/rankings#areas'],
      ['/ski-resorts', '/mountains', '/regions'],
      ['/snow-cover', '/stations', '/upper-air'],
    ].map((group) => group.map((path) => prefix + path));
    const hrefs = (markup: string) => Array.from(markup.matchAll(/<a href="([^"]*)"/g), ([, href]) => href);
    const navs = html.match(/<header\b[\s\S]*?<\/header>/)?.[0].match(/<nav\b[\s\S]*?<\/nav>/g) ?? [];
    assert.equal(navs.length, 2);
    assert.deepEqual(navs[0].match(/<details\b[\s\S]*?<\/details>/g)?.map(hrefs), groups);
    for (const nav of navs) assert.deepEqual(hrefs(nav), [...groups.flat(), prefix + '/docs']);
    // Metrics and quality is linked where readings appear, not from the header.
    assert.ok(
      !html.match(/<header\b[\s\S]*?<\/header>/)?.[0].includes('/methodology'),
      'no header link to the methodology page',
    );
    const section = html.match(/<section\b[^>]*class="getting-started"[^>]*>([\s\S]*?)<\/section>/)?.[1];
    assert.ok(section?.includes('<a href="' + prefix + '/docs">'));
    const markdown = await (await get(prefix + '/.md')).text();
    const gettingStarted = markdown.slice(
      markdown.indexOf('\n## GETTING STARTED\n'),
      markdown.indexOf('\n## USE CASES\n'),
    );
    assert.ok(gettingStarted.includes('](' + origin + prefix + '/docs)'));
  }
});

test('both landing pages publish the same FAQ questions and answers in HTML and Markdown', async () => {
  for (const prefix of ['', '/en']) {
    const html = await (await get(prefix || '/')).text();
    const markdownPath = prefix + '/.md';
    assert.ok(html.includes('href="' + markdownPath + '"'));
    const response = await get(markdownPath);
    assert.equal(response.headers.get('content-type'), 'text/markdown; charset=utf-8');
    const markdownText = escapeHtml(await response.text());
    const faq = html.match(/<section\b[^>]*class="home-faq"[^>]*>([\s\S]*?)<\/section>/)?.[1];
    assert.ok(faq);
    assert.match(faq, /Open-Meteo/);
    assert.ok(faq.includes(prefix + '/methodology#forecast'));
    const disclosures = faq.match(/<details\b[^>]*>[\s\S]*?<\/details>/g) ?? [];
    assert.ok(disclosures.length > 0);
    const titles = [];
    for (const disclosure of disclosures) {
      const question = disclosure.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/)?.[1];
      assert.ok(question);
      const title = question.replace(/<[^>]+>/g, '').trim();
      titles.push(title);
      const paragraph = disclosure.match(/<p\b[^>]*>([\s\S]*?)<\/p>/)?.[1];
      assert.ok(paragraph);
      const answer = paragraph
        .replace(/<a\b[^>]*>[\s\S]*?<\/a>/g, '')
        .replace(/<[^>]+>/g, '')
        .trim();
      assert.ok(answer && markdownText.includes(answer), 'Markdown answer to ' + title);
    }
    // The Markdown FAQ lists exactly the HTML questions, in the same order.
    const faqStart = markdownText.indexOf('## FAQ\n');
    assert.ok(faqStart >= 0);
    assert.deepEqual(
      [...markdownText.slice(faqStart).matchAll(/^#### (.+)$/gm)].map(([, heading]) => heading),
      titles,
    );
  }
});

test('the bilingual landing pages show the same illustrative rankings and current-data links in HTML and Markdown', async () => {
  for (const prefix of ['', '/en']) {
    const html = await (await get(prefix || '/')).text();
    const markdown = await (await get(prefix + '/.md')).text();
    const chat = html
      .match(/<section\b[^>]*>[\s\S]*?<\/section>/g)
      ?.find((section) => section.includes('data-chat-demo'));
    assert.ok(chat);
    assert.ok(chat.includes('<small class="sample-label" id="chat-sample" lang="en">SAMPLE DATA</small>'));
    assert.equal(html.match(/SAMPLE DATA/g)?.length, 2);
    assert.doesNotMatch(
      html,
      /会話例とグラフの数値はサンプルです。|The conversations and chart use sample snow data\./,
    );
    assert.match(html, /<div class="home-snowflake"><canvas [^>]*aria-hidden="true"><\/canvas><\/div>/);
    // Markdown only includes the conversations and keeps their localized explanation.
    assert.doesNotMatch(markdown, /SAMPLE DATA/);
    assert.ok(
      markdown.includes(prefix ? 'These conversations use sample snow readings.' : '会話例の観測値はサンプルです。'),
    );
    assert.match(chat, /<div\b[^>]*\bdata-nosnippet\b[^>]*>\s*<article data-chat-scene/);
    const scenes = chat.match(/<article\b[^>]*\bdata-chat-scene\b[^>]*>[\s\S]*?<\/article>/g) ?? [];
    assert.ok(scenes.length > 0);
    const markdownText = escapeHtml(markdown);
    const markdownRows = markdownText.split('\n').filter((line) => /^\d+\. /.test(line));
    const expectedRows = [];
    let scheduledScenes = 0;
    for (const scene of scenes) {
      // Scenes are readable without JavaScript; the script only animates them.
      assert.doesNotMatch(scene.slice(0, scene.indexOf('>')), /\bhidden\b/);
      const prompts = [...scene.matchAll(/<span data-chat-prompt>([^<]+)<\/span>/g)];
      const answers = [...scene.matchAll(/<[^>]*\bdata-chat-answer\b[^>]*>\s*<p>(.*?)<\/p>/g)];
      // A scheduled task can start a conversation; its notice stands in for the opening question.
      const schedules = [
        ...scene.matchAll(/<p class="chat-schedule" data-chat-schedule><svg\b[\s\S]*?<\/svg>([^<]+)<\/p>/g),
      ];
      const opener = scene.match(
        /<div class="chat-turn" data-chat-turn>\s*<p class="(chat-question|chat-schedule)"/,
      )?.[1];
      if (opener === 'chat-schedule') scheduledScenes += 1;
      assert.ok(prompts.length > 0 && answers.length > 0);
      for (const [, message] of [...prompts, ...answers, ...schedules]) {
        assert.ok(markdownText.includes(message.replace(/<[^>]+>/g, '')), message);
      }
      const ranking = scene.match(/<ol\b[^>]*>([\s\S]*?)<\/ol>/)?.[1] ?? '';
      const rows = [...ranking.matchAll(/<li><span>([^<]+)<\/span><b>(\d+) cm<\/b><\/li>/g)];
      expectedRows.push(...rows.map(([, label, amount], rank) => rank + 1 + '. ' + label + ' — ' + amount + ' cm'));
      for (const [, href] of scene.matchAll(/<a\b[^>]*\bhref="(\/[^"]*)"/g)) {
        // Both sides HTML-escaped, so a query with & compares equal.
        assert.ok(markdownText.includes('](' + origin + href + ')'), href);
      }
    }
    assert.ok(expectedRows.length > 0);
    assert.deepEqual(markdownRows, expectedRows);
    assert.ok(scheduledScenes > 0, 'a conversation started by a scheduled task');
  }
});

test('data representation escapes JMA text and query text in markup and JSON-LD', () => {
  const term = '" onfocus="bad';
  const url = new URL('/stations', origin);
  url.searchParams.set('q', term);
  const station = '</script><script>alert(1)</script> | **';
  const page = {
    title: station,
    description: 'JMA',
    dataset: {},
    dataView: { facts: [{ label: 'Query', value: term }] },
    sections: [{ table: { headers: ['Station'], rows: [[link(station, '/stations/48141')]] } }],
  };
  const html = renderPage(page, '/stations', url, 'ja', false);
  assert.ok(!html.includes('</script><script>'));
  assert.ok(!html.includes(' onfocus="bad'));
  assert.ok(html.includes('<dd>&quot; onfocus=&quot;bad</dd>'), 'the query is escaped in the displayed conditions');
  assert.match(html, /&lt;script&gt;/);
  const md = renderPage(page, '/stations', url, 'ja', true);
  assert.ok(md.includes('https://powder.example/stations/48141'));
  assert.ok(md.includes('\\| \\*\\*'));
});

test('edge cache admits only supported data paths and canonical query variants', () => {
  const canCache = (path: string) => {
    const url = new URL(path, origin);
    return cacheable(url.pathname, url);
  };
  assert.ok(canCache('/stations/48141/hourly?hours=336'));
  assert.ok(canCache('/stations/48141/hourly?hours=100'));
  assert.ok(canCache('/rankings'));
  assert.ok(canCache('/stations/48141/daily?days=30'));
  assert.ok(!canCache('/stations/48141/daily?days=31'));
  assert.ok(canCache('/stations/48141/statistics?hours=18'));
  assert.ok(canCache('/rankings/snowfall/24h?limit=10'));
  assert.ok(canCache('/regions/nagano/rankings/snowfall/24h?limit=100'));
  assert.ok(canCache('/ski-resorts'));
  assert.ok(canCache('/mountains/hokkaido'));
  assert.ok(!canCache('/stations?q=Hakuba'));
  assert.ok(!canCache('/stations/48141/hourly?hours=1234'));
  assert.ok(!canCache('/stations/48141/hourly?hours=0336'));
  assert.ok(!canCache('/stations/48141?__pc_format=markdown'));
});

test('each cached page query has one canonical URL, read as the page reads it', () => {
  const canonical = (path: string) => {
    const url = new URL(path, origin);
    return cacheQuery(url.pathname, url);
  };
  for (const [path, query] of [
    ['/rankings?utm_source=share', ''],
    ['/stations?x=1', ''],
    ['/stations/48141/hourly?x=1&hours=0100&hours=24', '?hours=100'],
    ['/stations/48141/daily?days=07', '?days=7'],
    ['/stations/48141/statistics?hours=2.4e1', '?hours=24'],
    ['/stations/48141/statistics?hours=%2B18.0', '?hours=18'],
    ['/rankings/snowfall/24h?limit=007', '?limit=7'],
    ['/regions/nagano/rankings/snowfall/24h?region=tokyo&limit=05', '?limit=5'],
    ['/ski-resorts?x=1', ''],
    ['/mountains/nagano?page=2', ''],
    // Values the page rejects, search terms and unresolved areas keep the page out of the cache.
    ['/stations/48141/hourly?hours=337', null],
    ['/stations/48141/hourly?hours=24.0', null],
    ['/stations/48141/statistics?hours=24.5', null],
    ['/rankings/snowfall/24h?limit=5&region=atlantis', null],
    ['/stations?element=snow_depth&x=1', null],
    ['/stations/nearby?latitude=36.7&longitude=137.85', null],
    ['/docs?x=1', null],
  ] as const) {
    assert.equal(canonical(path), query, path);
  }
});

test('the sitemap index lists each fixed localized URL once, in the sitemap for its kind of page', async () => {
  const data = {
    listStations: async () => ({
      stations: [station, { id: '11001', elements: ['precipitation'] }],
      nationwideTotal: 2,
    }),
    regions: async () => [
      { id: 'nagano', snowCount: 1 },
      { id: 'koshin', snowCount: 1 },
      { id: 'tokai', snowCount: 0 },
      { id: 'okinawa', snowCount: 0 },
    ],
  } as unknown as SnowData;
  const locs = async (path: string) => {
    const xml = await (await discovery(path, origin, data))!.text();
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  };
  const children = await locs('/sitemap.xml');
  assert.deepEqual(
    children.map((loc) => loc.slice(origin.length)),
    [
      '/sitemap-pages.xml',
      '/sitemap-upper-air.xml',
      '/sitemap-places.xml',
      '/sitemap-regions.xml',
      '/sitemap-rankings.xml',
      '/sitemap-stations.xml',
      '/sitemap-stations-hourly.xml',
      '/sitemap-stations-daily.xml',
      '/sitemap-stations-statistics.xml',
    ],
  );
  const listed = new Map<string, string>();
  for (const child of children) {
    for (const loc of await locs(child.slice(origin.length))) {
      assert.ok(!listed.has(loc), loc + ' is listed once');
      listed.set(loc, child.slice(origin.length));
    }
  }
  const expected: Record<string, string[]> = {
    '/sitemap-pages.xml': [...guidePaths, '/stations', '/regions', '/rankings', '/snow-cover'],
    '/sitemap-upper-air.xml': ['/upper-air', '/upper-air/47412', '/upper-air/47991'],
    '/sitemap-places.xml': ['/ski-resorts', '/mountains', '/mountains/hokkaido', '/mountains/okinawa'],
    '/sitemap-regions.xml': ['/regions/nagano', '/regions/koshin', '/regions/tokai', '/regions/okinawa'],
    '/sitemap-rankings.xml': [
      '/rankings/snowfall/72h',
      '/regions/nagano/rankings/snowfall/3h',
      '/regions/koshin/rankings/snowfall/72h',
    ],
    '/sitemap-stations.xml': ['/stations/48141', '/stations/11001'],
    '/sitemap-stations-hourly.xml': ['/stations/48141/hourly', '/stations/11001/hourly'],
    '/sitemap-stations-daily.xml': ['/stations/48141/daily', '/stations/11001/daily'],
    '/sitemap-stations-statistics.xml': ['/stations/48141/statistics'],
  };
  for (const [child, paths] of Object.entries(expected)) {
    for (const path of paths) {
      for (const lang of ['ja', 'en'] as const) assert.equal(listed.get(origin + localPath(path, lang)), child, path);
    }
  }
  assert.ok(!listed.has(origin + '/stations/11001/statistics'));
  assert.ok(!listed.has(origin + '/regions/okinawa/rankings/snowfall/24h'));
  assert.ok(!listed.has(origin + '/regions/tokai/rankings/snowfall/24h'));
  assert.equal(await discovery('/sitemap-unknown.xml', origin, data), null);
  for (const path of ['/llms.txt', '/robots.txt']) {
    assert.ok((await (await discovery(path, origin, data))!.text()).includes(origin + '/sitemap.xml'));
  }
});

test('indexes describe collections and reproduce station search conditions in both formats', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  t.mock.method(SnowData.prototype, 'listStations', async () => ({ stations: [], nationwideTotal: 1 }));
  t.mock.method(SnowData.prototype, 'regions', async () => [
    { id: 'chubu', name: '中部地方', count: 1, snowCount: 1 },
    { id: 'koshin', name: '甲信', count: 1, snowCount: 1 },
    { id: 'nagano', name: '長野県', count: 1, snowCount: 1 },
  ]);
  t.mock.method(SnowData.prototype, 'snowAreas', async () => new Set(['chubu', 'nagano', 'koshin']));
  t.mock.method(SnowData.prototype, 'snowfallTotals', async () => ({
    start: '2026-12-17T21:00:00+09:00',
    end: '2026-12-17T22:00:00+09:00',
    hours: 1,
    latestPublishedAt: null,
    unpublishedHours: ['2026-12-17T22:00:00+09:00'],
    unit: 'cm' as const,
    rows: [],
    total: 1,
    eligible: 0,
    excluded: 1,
    source: 'https://www.jma.go.jp/bosai/amedas/',
    url: origin + '/observations/snowfall-totals',
  }));
  t.mock.method(SnowData.prototype, 'rankings', async () => ({
    observedAt: null,
    total: 1,
    eligible: 0,
    excluded: 1,
    rows: [],
  }));
  const term = '小谷村';
  const query = '?' + new URLSearchParams({ q: term, region: 'chubu' });
  for (const prefix of ['', '/en']) {
    for (const path of ['/regions', '/rankings']) {
      const html = await (await get(prefix + path)).text();
      const schema = structuredData(html);
      assert.equal(schema['@type'], 'CollectionPage', path);
      assert.equal(schema.variableMeasured, undefined);
      if (path === '/rankings') {
        const md = await (await get(prefix + path + '.md')).text();
        for (const message of prefix
          ? ['There are no eligible snowfall readings', 'Some hours in this period are not published yet']
          : ['順位付けできる降雪量はありません', '1時間降雪量が未公開の時刻がある']) {
          assert.ok(html.includes(message) && md.includes(message), message);
        }
        for (const area of ['', '/regions/chubu', '/regions/nagano', '/regions/koshin']) {
          const ranking = prefix + area + '/rankings/snowfall/24h';
          assert.ok(html.includes('href="' + ranking + '"'), ranking);
          assert.ok(md.includes('](' + origin + ranking + ')'), ranking);
        }
        const members = prefix ? 'Yamanashi, Nagano' : '山梨県、長野県';
        assert.ok(html.includes(members) && md.includes(members));
      }
    }
    const path = prefix + '/stations';
    const response = await get(path + query);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, follow');
    const html = await response.text();
    const schema = structuredData(html);
    assert.equal(schema['@type'], 'CollectionPage');
    assert.equal(schema.variableMeasured, undefined);
    assert.equal(schema.url, origin + path + query);
    assert.ok(html.includes('href="' + schema.isBasedOn + '"'));
    assert.ok(html.includes('<link rel="canonical" href="' + origin + path + '"'));
    const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1];
    assert.ok(main);
    // The search box keeps every condition, so a reader can change the name alone.
    const form = main.match(/<form\b[^>]*role="search"[\s\S]*?<\/form>/)?.[0];
    assert.ok(form?.includes(`method="get" action="${path}"`));
    assert.match(form, new RegExp(`<input type="search"[^>]* name="q"[^>]* value="${term}"`));
    assert.ok(form.includes('<input type="hidden" name="region" value="chubu">'));
    assert.ok(html.includes('<link rel="stylesheet" href="/search.css">'));
    assert.ok(html.includes('<script type="module" src="/station-search.js"></script>'));
    const all = prefix ? 'Show all stations' : 'すべての観測所を表示';
    assert.ok(main.includes(`<a href="${path}">${all}</a>`));
    // The methodology link sits among the facts above the data; the Markdown link closes the page.
    const [beforeRows, afterRows] = main.split('<table');
    assert.ok(beforeRows.includes('href="' + prefix + '/methodology"'));
    assert.ok(!beforeRows.includes('.md'));
    assert.ok(
      afterRows
        .split('</table>')
        .at(-1)
        ?.includes('href="' + path + '.md' + escapeHtml(query) + '"'),
    );
    const visible = main.replace(/<[^>]+>/g, '');
    const md = await (await get(path + '.md' + query)).text();
    assert.ok(md.includes(`[${all}](${origin + path}.md)`));
    for (const text of [visible, md]) {
      assert.ok(text.includes(term), 'visible search term');
      assert.ok(text.includes(prefix ? 'Chubu' : '中部地方'), 'selected area');
      assert.ok(text.includes(prefix ? 'No stations match' : '該当する観測所はありません'));
    }
    const [beforeTable, ...rest] = md.split('\n|');
    const title = prefix
      ? 'Station directory · Chubu · Results for “小谷村”'
      : '観測所一覧 · 中部地方 · 「小谷村」の検索結果';
    assert.equal(schema.name, title);
    assert.ok(md.startsWith('# ' + title + '\n'));
    const htmlLink = (prefix ? 'Page URL: ' : 'このページのURL：') + `[${title}](${origin + path + query})`;
    assert.ok(beforeTable.includes('](' + origin + prefix + '/methodology)'));
    assert.ok(!beforeTable.includes(htmlLink));
    const end = prefix ? 'End of list (0 entries)' : '一覧の終わり（0件）';
    assert.ok(
      rest
        .at(-1)
        ?.trimEnd()
        .endsWith(htmlLink + '\n\n' + end),
    );
  }
});

test('Datasets meet the search description length rule and link their reuse license in both languages', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  t.mock.method(SnowData.prototype, 'rankings', async () => ({
    observedAt: null,
    total: 0,
    eligible: 0,
    excluded: 0,
    rows: [],
  }));
  t.mock.method(SnowData.prototype, 'region', async () => ({ name: '長野県', observedAt: null, stations: [] }));
  for (const prefix of ['', '/en']) {
    for (const path of ['/rankings/snowfall/24h', '/regions/nagano/rankings/snowfall/3h', '/regions/nagano']) {
      const html = await (await get(prefix + path)).text();
      const schema = structuredData(html);
      assert.equal(schema['@type'], 'Dataset', path);
      assert.ok(schema.description.includes(prefix ? 'JMA' : '気象庁'), path);
      assert.equal(schema.license, origin + prefix + '/terms#reuse', path);
    }
    assert.ok((await (await get(prefix + '/terms')).text()).includes('id="reuse"'));
  }
});

test('pages use the same words for periods, readings, station counts, areas and percentages', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  t.mock.method(SnowData.prototype, 'statistics', async () => ({
    station,
    hours: 168,
    start: '2026-12-01T09:00:00+09:00',
    end: '2026-12-08T08:00:00+09:00',
    unit: 'cm',
    snowDepth: {
      min: 10,
      max: 30,
      mean: 20,
      validCount: 155,
      expectedCount: 168,
      coverage: 155 / 168,
      quasiNormalCount: 0,
    },
    lastValidObservedAt: null,
    source: origin + '/csv',
    url: station.url + '/statistics',
    historyUrl: station.url + '/hourly?hours=168',
  }));
  t.mock.method(SnowData.prototype, 'regions', async () => [
    { id: 'chubu', name: '中部地方', count: 1, snowCount: 1 },
    { id: 'nagano', name: '長野県', count: 1, snowCount: 1 },
  ]);
  t.mock.method(SnowData.prototype, 'searchObservations', async () => ({
    observedAt: null,
    total: 0,
    rows: [],
    source: origin + '/csv',
  }));
  const strip = (html: string) => html.replace(/<[^>]+>/g, '');
  for (const [prefix, expected] of [
    [
      '',
      {
        statistics: ['24時間', '3日間', '7日間', '14日間', '最後の有効な観測値', '有効な観測値なし', '92.26 %'],
        regions: ['観測所数'],
        search: ['標高の下限', '積雪深の上限'],
      },
    ],
    [
      '/en',
      {
        statistics: ['24 hours', '3 days', '7 days', '14 days', 'Last valid reading', 'No valid readings', '92.26 %'],
        regions: ['Station count', 'Observation stations by area'],
        search: ['Elevation at least', 'Snow depth at most'],
      },
    ],
  ] as const) {
    const header = (await (await get(prefix + '/regions')).text()).match(/<header\b[\s\S]*?<\/header>/)?.[0];
    assert.ok(header?.includes('>' + (prefix ? 'Areas' : '地域') + '<'), 'navigation');
    const pages = {
      statistics: '/stations/48141/statistics',
      regions: '/regions',
      search: '/observations/search?region=nagano&min_elevation=500&max_snow_depth=80',
    };
    for (const [name, path] of Object.entries(pages) as [keyof typeof pages, string][]) {
      const [base, query = ''] = path.split('?');
      const main = (await (await get(prefix + path)).text()).match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1];
      assert.ok(main);
      const html = strip(main);
      const md = await (await get(prefix + base + '.md' + (query && '?' + query))).text();
      for (const text of [html, md]) {
        for (const value of expected[name]) assert.ok(text.includes(value), name + ': ' + value);
        assert.ok(!text.includes('実測'), name);
        assert.ok(!/\d%/.test(text), name + ' percent spacing');
        assert.ok(!/\b\d+ h\b/.test(text), name + ' period label');
      }
    }
  }
});

test('station history distinguishes no snow phenomenon, zero and missing in both formats and languages', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  const observed = { state: 'observed', value: 0, unit: 'cm', quality: 8, sourceUrl: origin + '/csv-source' } as const;
  const states = [
    { ...observed, state: 'no_phenomenon', value: null },
    observed,
    { ...observed, state: 'missing', value: null, quality: 1 },
  ] as const;
  const observations = states.map((snowDepth, index) => {
    const time = (minute: number) => jstTimestamp(Date.UTC(2026, 10, 30, index, minute));
    const observedAt = time(0);
    const snowfall24h = { ...observed, quality: [5, 8, 8][index] };
    return {
      observedAt,
      fetchedAt: time(1),
      publishedAt: time(2),
      snowDepth,
      snowfall24h,
      snowfall1h: {
        ...(index === 2 ? states[2] : observed),
        observedAt,
        fetchedAt: time(3),
        publishedAt: time(4),
        value: [0, 3, null][index],
        quality: [0, 4, 6][index],
        qualitySystem: 'amedas_aqc',
        sourceUrl: origin + '/hourly-source/' + index,
      },
    };
  });
  t.mock.method(SnowData.prototype, 'history', async () => ({
    station,
    observations,
    availableFrom: observations[0].observedAt,
    availableTo: observations[2].observedAt,
    hours: 3,
  }));
  for (const [prefix, none, missing, normal, unreported] of [
    ['', '積雪なし', '欠測', '8 (正常値)', '1 (資料なし)'],
    ['/en', 'No snow on the ground', 'Missing', '8 (normal)', '1 (unreported)'],
  ]) {
    for (const accept of ['text/html', 'text/markdown']) {
      const response = await get(prefix + '/stations/48141/hourly?hours=3', { accept });
      assert.equal(response.status, 200);
      const body = await response.text();
      const hourly = prefix ? '1-hour snowfall' : '1時間降雪量';
      assert.ok(body.includes(hourly));
      const isHtml = accept === 'text/html';
      if (isHtml) {
        const dataset = structuredData(body);
        assert.equal(dataset['@type'], 'Dataset');
        assert.equal(dataset.spatialCoverage.identifier, station.id);
        assert.equal(dataset.temporalCoverage, observations[0].observedAt + '/' + observations[2].observedAt);
        assert.deepEqual(
          dataset.variableMeasured.map((v: { name: string; unitText?: string }) => [v.name, v.unitText]),
          [
            ['Snow depth', 'cm'],
            ['1-hour snowfall', 'cm'],
            ['24-hour snowfall', 'cm'],
          ],
        );
        assert.ok(dataset.isBasedOn.includes('https://www.jma.go.jp/bosai/amedas/'));
        assert.match(body, /class="quantity-number">0<\/span> <span class="quantity-unit">cm<\/span>/);
        for (const state of [none, missing]) assert.ok(body.includes('class="reading-state">' + state + '</span>'));
        assert.match(body, /<caption\b[^>]*>[^<]+<\/caption>/);
        assert.match(body, /<th\b[^>]*scope="row"/);
        assert.match(body, /<th\b[^>]*scope="col"/);
      }
      const rows = (isHtml ? (body.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g) ?? []) : body.split('\n')).filter((row) =>
        row.includes(origin + '/hourly-source/'),
      );
      assert.deepEqual(
        rows.map((row) => Number(row.match(/\/hourly-source\/(\d+)/)?.[1])),
        [2, 1, 0],
      );
      const expectedRows = [
        [none, '0 cm', normal, 'AQC 0 ' + (prefix ? '(normal)' : '(正常値)')],
        ['0 cm', '3 cm', 'AQC 4 ' + (prefix ? '(insufficient data)' : '(資料不足値)')],
        [missing, unreported, 'AQC 6'],
      ];
      for (const [i, [depth, ...values]] of expectedRows.entries()) {
        const source = origin + '/hourly-source/' + i;
        const row = rows.find((row) => row.includes(source));
        assert.ok(row, source);
        const depthValue = isHtml
          ? row.match(/<\/th><td>(.*?)<\/td>/)?.[1].replace(/<[^>]+>/g, '')
          : row.split('|')[2].split(' · ')[0].trim();
        assert.equal(depthValue, depth);
        const linkLabel = isHtml
          ? [...row.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].find((m) => m[1] === source)?.[2]
          : [...row.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].find((m) => m[2] === source)?.[1];
        assert.ok(linkLabel, 'labeled source link');
        assert.doesNotMatch(linkLabel, /\d+ cm|AQC/);
        if (isHtml) {
          assert.ok(row.includes('datetime="' + observations[i].observedAt + '"'));
          const target = row.match(/<button\b[^>]*\bpopovertarget="([^"]+)"/)?.[1];
          assert.ok(target && row.includes('id="' + target + '"'));
          const dataCells = row.slice(row.indexOf('</th>'));
          const warning = prefix ? ['quasi-normal, caution', 'insufficient data'] : ['準正常値・注意', '資料不足値'];
          if (i < warning.length) assert.ok(dataCells.includes(warning[i]));
          assert.ok(!dataCells.includes(source), 'source details belong in the row popover');
          for (const time of [
            observations[i].fetchedAt,
            observations[i].publishedAt,
            observations[i].snowfall1h.fetchedAt,
            observations[i].snowfall1h.publishedAt,
          ]) {
            assert.ok(row.includes('datetime="' + time + '"'), time);
          }
        } else {
          for (const minute of ['01', '02', '03', '04']) {
            const time = (9 + i).toString().padStart(2, '0') + ':' + minute + ' JST';
            assert.ok(row.includes(time), time);
          }
        }
        const text = row.replace(/<[^>]+>/g, '');
        for (const value of values) assert.ok(text.includes(value), value);
      }
    }
  }
});

test('station pages name the methodology page, each data source and the weather observation times', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  const at = '2026-12-02T23:00:00+09:00';
  // Both sources were fetched in the same minute, a few seconds apart.
  const after = (seconds: number) => jstTimestamp(Date.parse(at) + 5 * 60_000 + seconds * 1000);
  const csv = { value: 4, state: 'observed', unit: 'cm', quality: 8, sourceUrl: origin + '/csv' } as const;
  const weatherStation = { ...station, elements: ['snow_depth', 'temperature', 'wind'] };
  const observation = {
    observedAt: at,
    fetchedAt: after(48),
    publishedAt: after(50),
    snowDepth: csv,
    snowfall24h: csv,
    snowfall1h: {
      ...csv,
      quality: 0,
      qualitySystem: 'amedas_aqc',
      sourceUrl: origin + '/amedas',
      observedAt: at,
      fetchedAt: after(12),
      publishedAt: after(50),
    },
    snowfallPeriods: [],
  };
  t.mock.method(SnowData.prototype, 'history', async () => ({
    station: weatherStation,
    availableFrom: at,
    availableTo: at,
    observations: [observation],
  }));
  t.mock.method(SnowData.prototype, 'latest', async () => ({
    station: weatherStation,
    observation,
    snowDepthChanges: [],
    seasonSnowfall: null,
  }));
  for (const [prefix, labels] of [
    [
      '',
      {
        page: '指標と品質',
        csv: '気象庁 最新データCSV',
        amedas: '気象庁 アメダス',
        source: '値・品質・データソース',
        fetched: '気象観測値の取得時刻',
        published: '気象観測値の公開時刻',
        updates: '毎時の気象観測値（アメダス）',
        time: '2026年12月2日 23:05 JST',
        split: '1時間降雪量 ',
      },
    ],
    [
      '/en',
      {
        page: 'Metrics and quality',
        csv: 'JMA latest data CSV',
        amedas: 'JMA AMeDAS',
        source: 'Value, quality and source',
        fetched: 'Weather observations fetched',
        published: 'Weather observations published',
        updates: 'Hourly weather observations (AMeDAS)',
        time: 'Dec 2, 2026 23:05 JST',
        split: '1-hour snowfall ',
      },
    ],
  ] as const) {
    // The page links to the methodology from its facts, beside the readings; the header leaves it out.
    const html = await (await get(prefix + '/stations/48141')).text();
    const header = html.match(/<header\b[\s\S]*?<\/header>/)?.[0];
    assert.ok(header && !header.includes('/methodology'), 'no header link to the methodology page');
    const main = html.match(/<main\b[\s\S]*?<\/main>/)?.[0];
    assert.ok(main?.includes('>' + labels.page + '</a>'), labels.page);
    assert.ok(!main.includes('Methodology'));

    const latest = await (await get(prefix + '/stations/48141.md')).text();
    for (const text of [
      '[' + labels.csv + '](' + origin + '/csv)',
      '[' + labels.amedas + '](' + origin + '/amedas)',
      labels.source,
      labels.updates,
    ]) {
      assert.ok(latest.includes(text), text);
    }

    const hourly = await (await get(prefix + '/stations/48141/hourly.md?hours=24')).text();
    const header24 = hourly.split('\n').find((line) => line.includes(labels.fetched));
    assert.ok(header24?.includes(labels.published));
    const row = hourly.split('\n').find((line) => line.includes(origin + '/amedas'));
    assert.ok(row?.includes(labels.time), labels.time);
    // Times that differ only in seconds read the same, so the cell names one time.
    assert.ok(!row.includes(labels.split + labels.time), 'one fetch time');
  }
});

test('not-observed readings show their quality code without a conflicting meaning', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  const at = '2026-12-02T23:00:00+09:00';
  const notObserved = {
    value: null,
    state: 'not_observed',
    unit: 'cm',
    quality: 0,
    sourceUrl: origin + '/csv',
  } as const;
  const weatherStation = { ...station, elements: ['snow_depth', 'temperature', 'wind'] };
  t.mock.method(SnowData.prototype, 'latest', async () => ({
    station: weatherStation,
    observation: {
      observedAt: at,
      fetchedAt: at,
      publishedAt: at,
      snowDepth: notObserved,
      snowfall24h: notObserved,
      snowfall1h: {
        ...notObserved,
        quality: 7,
        qualitySystem: 'amedas_aqc',
        sourceUrl: origin + '/amedas',
        observedAt: at,
        fetchedAt: at,
        publishedAt: at,
      },
      snowfallPeriods: [],
      weather: {
        observedAt: at,
        fetchedAt: at,
        publishedAt: at,
        sourceUrl: origin + '/amedas-weather',
        qualitySystem: 'amedas_aqc',
        temperature: { value: null, unit: '°C', quality: 7, state: 'not_observed' },
      },
      dayExtremes: {
        reportingDate: '2026-12-02',
        asOf: at,
        qualitySystem: 'jma_csv',
        temperatureMax: {
          value: null,
          unit: '°C',
          quality: 0,
          state: 'not_observed',
          sourceUrl: origin + '/extremes',
          occurredAt: null,
          timeQuality: null,
        },
      },
    },
    snowDepthChanges: [],
    seasonSnowfall: null,
  }));
  for (const [prefix, state, quality, meanings] of [
    ['', '観測なし', '品質 ', ['統計しない', '観測・統計', '観測対象外']],
    ['/en', 'Not observed', 'Quality ', ['not calculated', 'not an observed', 'not observed)']],
  ] as const) {
    const md = await (await get(prefix + '/stations/48141.md')).text();
    const lines = md.split('\n');
    const row = (source: string) => lines.find((line) => line.includes(source) && line.includes(state));
    // The latest data CSV and AMeDAS snow tables give the code in its own column.
    assert.match(row(origin + '/csv') ?? '', /\| 0 \|/);
    assert.match(row(origin + '/amedas)') ?? '', /\| AQC 7 \|/);
    // Weather and hourly CSV cells put the code after the state.
    assert.ok(row(origin + '/amedas-weather')?.includes(state + ' · ' + quality + 'AQC 7 · '));
    assert.ok(row(origin + '/extremes')?.includes(state + ' · ' + quality + '0 · '));
    for (const meaning of meanings) {
      assert.ok(!lines.some((line) => line.includes(state) && line.includes(meaning)), meaning);
    }
  }
});

test('station pages show only the humidity, sunshine, weather and visibility a station reports', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  const at = (hour: number) => jstTimestamp(Date.UTC(2026, 11, 7, hour));
  const weatherStation = { ...station, elements: ['temperature', 'wind'] };
  const observed = { state: 'observed', quality: 0 } as const;
  const weather = (hour: number, readings: object = {}) => ({
    observedAt: at(hour),
    fetchedAt: at(hour),
    publishedAt: at(hour),
    sourceUrl: origin + '/amedas/' + hour,
    qualitySystem: 'amedas_aqc',
    temperature: { ...observed, value: -2, unit: '°C' },
    windSpeed: { ...observed, value: 3, unit: 'm/s' },
    windDirection: { ...observed, value: 'NW', unit: 'compass' },
    ...readings,
  });
  const reported = (label: string) =>
    weather(16, {
      relativeHumidity: { ...observed, value: 93, unit: '%' },
      sunshineDuration: { ...observed, value: 0.1, unit: 'h' },
      presentWeather: { ...observed, value: 10, unit: 'code', label },
      visibility: { ...observed, quality: 1, value: 6250, unit: 'm' },
    });
  for (const [prefix, fields, snowName, gaps, sunshine] of [
    [
      '',
      ['相対湿度', '日照時間', '天気', '視程'],
      '雪（10）',
      ['欠測', '未取得', '準正常値・注意'],
      '日照時間は表示時刻までの1時間分です。',
    ],
    [
      '/en',
      ['Relative humidity', 'Sunshine duration', 'Weather', 'Visibility'],
      'Snow (10)',
      ['Missing', 'Not collected', 'quasi-normal, caution'],
      'Sunshine duration covers the hour ending at the time shown.',
    ],
  ] as const) {
    const history = t.mock.method(SnowData.prototype, 'history', async () => ({
      station: weatherStation,
      availableFrom: at(14),
      availableTo: at(16),
      observations: [
        { observedAt: at(14) },
        {
          observedAt: at(15),
          weather: weather(15, { relativeHumidity: { state: 'missing', quality: 6, value: null } }),
        },
        { observedAt: at(16), weather: reported(snowName.slice(0, -4).trim()) },
      ],
    }));
    const latest = t.mock.method(SnowData.prototype, 'latest', async () => ({
      station: weatherStation,
      observation: { observedAt: at(16), weather: reported(snowName.slice(0, -4).trim()) },
      snowDepthChanges: [],
      seasonSnowfall: null,
    }));
    const values = ['93 %', '0.1 h', snowName, '6250 m'];
    const strip = (line: string) => line.replace(/<[^>]+>/g, '');
    const html = await (await get(prefix + '/stations/48141')).text();
    assert.deepEqual(
      structuredData(html).variableMeasured.map((v: { name: string; unitText?: string }) => [v.name, v.unitText]),
      [
        ['Air temperature', '°C'],
        ['Wind direction', undefined],
        ['Wind speed', 'm/s'],
        ['Relative humidity', '%'],
        ['Sunshine duration', 'h'],
        ['Weather', undefined],
        ['Visibility', 'm'],
        ['Maximum temperature', '°C'],
        ['Minimum temperature', '°C'],
        ['Maximum wind speed', 'm/s'],
        ['Maximum gust', 'm/s'],
      ],
    );
    const md = await (await get(prefix + '/stations/48141.md')).text();
    assert.ok(
      md.includes(
        prefix
          ? '## Relative humidity, sunshine duration, weather, and visibility'
          : '## 相対湿度・日照時間・天気・視程',
      ),
    );
    assert.ok(md.includes(sunshine));
    for (const [index, field] of fields.entries()) {
      for (const body of [html.match(/<tr\b[^>]*>.*?<\/tr>/gs) ?? [], md.split('\n')]) {
        const row = body.find((line) => line.includes(field + '<') || line.startsWith('| ' + field + ' |'));
        assert.ok(row?.includes(origin + '/amedas/16'), field);
        assert.ok(strip(row).includes(values[index]), values[index]);
        assert.equal(strip(row).includes(gaps[2]), field === fields[3], field);
      }
    }

    const hourly = (await (await get(prefix + '/stations/48141/hourly.md?hours=3')).text())
      .split('\n')
      .filter((line) => line.startsWith('| '));
    const columns = hourly[0].split(' | ');
    const weatherColumns = prefix ? ['Air temperature', 'Wind direction', 'Wind speed'] : ['気温', '風向', '風速'];
    assert.ok(hourly[0].includes([...weatherColumns, ...fields].join(' | ')));
    const cell = (time: string, field: string) =>
      hourly.find((row) => row.startsWith('| ' + time))?.split(' | ')[columns.indexOf(field)] ?? '';
    const time = (hour: string) => (prefix ? 'Dec ' : '2026年12月') + hour;
    for (const [index, field] of fields.entries()) {
      assert.ok(cell(time(prefix ? '8, 2026 01:00' : '8日 01:00'), field).startsWith(values[index]), field);
      assert.ok(cell(time(prefix ? '7, 2026 23:00' : '7日 23:00'), field).startsWith(gaps[1]), field);
      const missing = cell(time(prefix ? '8, 2026 00:00' : '8日 00:00'), field);
      assert.ok(index ? missing.startsWith(gaps[1]) : missing.startsWith(gaps[0] + ' · ') && missing.includes('AQC 6'));
    }
    history.mock.restore();
    latest.mock.restore();
  }
  const plain = t.mock.method(SnowData.prototype, 'latest', async () => ({
    station: weatherStation,
    observation: { observedAt: at(16), weather: weather(16) },
    snowDepthChanges: [],
    seasonSnowfall: null,
  }));
  const md = await (await get('/en/stations/48141.md')).text();
  assert.ok(md.includes('Air temperature'));
  for (const field of ['Relative humidity', 'Sunshine duration', 'Visibility']) assert.ok(!md.includes(field), field);
  plain.mock.restore();
});

test('station tables consistently date each hourly metric using its own source time', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  const csvTime = '2026-12-02T23:00:00+09:00';
  const nextHour = '2026-12-03T00:00:00+09:00';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-03T02:00:00+09:00') });
  const reading = (present: boolean): Metric => ({
    value: present ? 4 : null,
    state: present ? 'observed' : 'missing',
    unit: 'cm',
    quality: present ? 8 : null,
    sourceUrl: null,
  });
  for (const [hourlyTime, present] of [
    [csvTime, true],
    [nextHour, true],
    [nextHour, false],
  ] as const) {
    const latest = t.mock.method(SnowData.prototype, 'latest', async () => ({
      station,
      observation: {
        observedAt: csvTime,
        snowDepth: { ...reading(true), state: 'no_phenomenon', value: null, quality: 4 },
        snowfall24h: { ...reading(true), value: 0, quality: 5 },
        snowfall1h: {
          ...reading(present),
          observedAt: hourlyTime,
          qualitySystem: 'amedas_aqc',
          quality: present ? 0 : null,
        },
        snowfallPeriods: [{ ...reading(true), hours: 24 }],
      },
      snowDepthChanges: [],
      seasonSnowfall: null,
    }));
    for (const prefix of ['', '/en']) {
      const csv = prefix ? 'Dec 2, 2026 23:00 JST' : '2026年12月2日 23:00 JST';
      const next = prefix ? 'Dec 3, 2026 00:00 JST' : '2026年12月3日 00:00 JST';
      const hourly = present ? (hourlyTime === csvTime ? csv : next) : '—';
      const observed = prefix ? 'Observed' : '観測時刻';
      const html = await (await get(prefix + '/stations/48141')).text();
      const times = html.match(new RegExp('<th scope="row">' + observed + '</th>((?:<td>.*?</td>){3})</tr>'));
      assert.ok(times, 'fixed observation time row');
      const labels = [...times[1].matchAll(/<td>(.*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
      assert.deepEqual(labels, [csv, hourly, csv]);
      const md = await (await get(prefix + '/stations/48141.md')).text();
      const summary = md.split('## ')[0];
      assert.ok(
        summary.includes(
          prefix
            ? 'Snow depth: No snow on the ground · Quality 4 (insufficient data)'
            : '積雪深: 積雪なし · 品質 4 (資料不足値)',
        ),
      );
      assert.ok(
        summary.includes(
          prefix
            ? '24-hour snowfall: 0 cm · Quality 5 (quasi-normal, caution)'
            : '24時間降雪量: 0 cm · 品質 5 (準正常値・注意)',
        ),
      );
      assert.ok(summary.includes(csv + (prefix ? ' (over 2 hours old)' : '（2時間超前）')));
      assert.ok(!summary.includes(next));
      const timesInTables = md
        .split('\n')
        .filter((line) =>
          /^\| (?:Snow depth|積雪深|1-hour snowfall|1時間降雪量|24-hour snowfall|24時間降雪量) \|/.test(line),
        );
      assert.deepEqual(
        timesInTables.slice(0, 4).map((line) => line.split('|')[3].trim()),
        [csv, hourly, csv, csv],
      );
    }
    latest.mock.restore();
  }
});

test('midnight precipitation shows the preceding reporting date on latest and hourly pages', async (t) => {
  const { SnowData, precipitationHours } = await import('@powdercrawl/snow-data/query');
  const observedAt = '2026-11-30T00:00:00+09:00';
  const reading = {
    value: 9.5,
    unit: 'mm',
    quality: 8,
    state: 'observed',
    sourceUrl: origin + '/precipitation-source',
  };
  const observation = {
    observedAt,
    fetchedAt: observedAt,
    publishedAt: observedAt,
    snowfall1h: {},
    precipitationToday: reading,
    precipitationDate: '2026-11-29',
    precipitationPeriods: precipitationHours.map((hours) => ({ ...reading, hours })),
  };
  const rainStation = { ...station, elements: ['precipitation'] };
  t.mock.method(SnowData.prototype, 'latest', async () => ({
    station: rainStation,
    observation,
    snowDepthChanges: [],
  }));
  t.mock.method(SnowData.prototype, 'history', async () => ({
    station: rainStation,
    observations: [observation],
    availableFrom: observedAt,
    availableTo: observedAt,
  }));
  for (const prefix of ['', '/en']) {
    const metricName = prefix ? 'Precipitation on the reporting day' : '対象日の累計降水量';
    for (const view of ['', '/hourly']) {
      for (const suffix of ['', '.md']) {
        const response = await get(prefix + '/stations/48141' + view + suffix);
        assert.equal(response.status, 200);
        const plain = (await response.text()).replace(/<[^>]+>/g, '');
        const report = plain.slice(plain.indexOf(metricName));
        assert.ok(report.includes(prefix ? 'Nov 29, 2026 JST' : '2026年11月29日 JST'));
        assert.ok(report.includes('9.5 mm'));
        assert.ok(plain.includes(prefix ? 'Nov 30, 2026 00:00 JST' : '2026年11月30日 00:00 JST'));
      }
    }
  }
});

test('station details link to the forecast at the station coordinates and elevation only when enabled', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  t.mock.method(SnowData.prototype, 'latest', async () => ({
    station: { ...station, elements: ['temperature'], latitude: 36.7012345, elevation: 0 },
    observation: {},
    snowDepthChanges: [],
  }));
  for (const prefix of ['', '/en']) {
    const path = origin + prefix + '/stations/48141';
    const target = origin + prefix + '/forecast?latitude=36.7012345&longitude=137.86&elevation=0';
    const label = prefix ? 'View nearby forecasts by model (Open-Meteo)' : '周辺のモデル別予報を見る（Open-Meteo）';
    const aloft = target + '&hourly=temperature_850hPa%2Ctemperature_700hPa%2Ctemperature_500hPa';
    const aloftLabel = prefix ? 'Temperature forecasts at 850, 700 and 500 hPa' : '上空の気温予報（850・700・500 hPa）';
    const env = { DB: {}, FORECAST_ENABLED: 'true' };
    const html = await (await app.request(path, {}, env)).text();
    const views = html.match(/<nav class="data-views"[^>]*>(.*?)<\/nav>/)?.[1];
    assert.ok(views?.includes(`<a href="${escapeHtml(target)}" rel="nofollow">${label}</a>`));
    assert.ok(views?.includes(`<a href="${escapeHtml(aloft)}" rel="nofollow">${aloftLabel}</a>`));
    const md = await (await app.request(path + '.md', {}, env)).text();
    assert.ok(md.includes(`[${label}](${target})`));
    assert.ok(md.includes(`[${aloftLabel}](${aloft})`));
    const disabled = await app.request(path, {}, { ...env, FORECAST_ENABLED: 'false' });
    assert.equal(disabled.status, 200);
    assert.doesNotMatch(await disabled.text(), /\/forecast\?/);
  }
});

test('station details show signed changes, exact JST comparison times, source links and endpoint quality', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  const endpoint = (day: number, value: number | null, quality: number, state: Metric['state'] = 'observed') => ({
    observedAt: jstTimestamp(Date.UTC(2026, 10, day, 15)),
    snowDepth: { value, unit: 'cm', quality, state, sourceUrl: origin + '/sources/' + day } satisfies Metric,
  });
  const end = endpoint(29, 28, 8);
  const threeDayStart = endpoint(26, 16, 5);
  const latest: NonNullable<Awaited<ReturnType<SnowData['latest']>>> = {
    station,
    observation: {
      ...end,
      snowfall1h: {
        ...end.snowDepth,
        value: 4,
        quality: 1,
        qualitySystem: 'amedas_aqc',
        observedAt: '2026-11-30T01:00:00+09:00',
        fetchedAt: '2026-11-30T01:10:00+09:00',
        publishedAt: '2026-11-30T01:11:00+09:00',
        sourceUrl: origin + '/hourly-source',
      },
      snowfallPeriods: [{ hours: 3, ...end.snowDepth }],
      snowfall24h: end.snowDepth,
      fetchedAt: null,
      publishedAt: null,
    },
    source: origin,
    url: station.url,
    seasonSnowfall: {
      ...end.snowDepth,
      value: null,
      state: 'no_phenomenon',
      startDate: '2026-11-01',
      endDate: '2026-11-29',
      fetchedAt: end.observedAt,
      publishedAt: end.observedAt,
    },
    snowDepthChanges: [
      { hours: 72, unit: 'cm', value: 12, start: threeDayStart, end, zeroAssumedAt: null, observedSpan: null },
      { hours: 168, unit: 'cm', value: -9, start: endpoint(22, 37, 8), end, zeroAssumedAt: null, observedSpan: null },
    ],
  };
  t.mock.method(SnowData.prototype, 'latest', async () => latest);
  async function check(values: string[], ja: string[], en: string[], absent: string[] = []) {
    const textAndLinks = (markup: string) =>
      markup.replace(/<a\b[^>]*\bhref="([^"]+)"[^>]*>/g, ' $1 ').replace(/<[^>]+>/g, '');
    for (const [prefix, localized] of [
      ['', ja],
      ['/en', en],
    ] as const) {
      // Expected times are written as YYYY-MM-DD HH:MM JST and rendered in each language's calendar format.
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const localTime = (text: string) =>
        text.replace(/(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2}) JST/g, (_, y, m, d, hm) =>
          prefix ? `${months[m - 1]} ${Number(d)}, ${y} ${hm} JST` : `${y}年${Number(m)}月${Number(d)}日 ${hm} JST`,
        );
      const labels = localized.map(localTime);
      const expectedValues = values.map(localTime);
      for (const accept of ['text/html', 'text/markdown']) {
        const response = await get(prefix + '/stations/48141', { accept });
        assert.equal(response.status, 200);
        const responseText = await response.text();
        const body = accept === 'text/html' ? responseText.split(/<main\b/)[1] : responseText;
        if (accept === 'text/html') assert.doesNotMatch(body, /<details class="reading-details"/);
        const start = body.indexOf(prefix ? 'Snow depth change' : '積雪深の変化');
        const end = body.indexOf(prefix ? 'Observation and update times' : '観測と更新');
        assert.ok(start >= 0 && end > start);
        const tables = body.slice(start, end);
        const text = textAndLinks(tables);
        const cells =
          accept === 'text/html'
            ? (tables.match(/<(?:td|th)\b[^>]*>[\s\S]*?<\/(?:td|th)>/g) ?? []).map(textAndLinks)
            : tables.split('|');
        for (const expected of [...expectedValues, ...labels]) {
          const parts = expected.split(' · ');
          if (parts.length === 1) assert.ok(text.includes(expected), expected);
          else
            assert.ok(
              cells.some((cell) => parts.every((part) => cell.includes(part))),
              expected,
            );
        }
        for (const unexpected of absent) assert.ok(!text.includes(unexpected), unexpected);
        assert.doesNotMatch(
          tables,
          /0 cmと仮定|assumed 0 cm|[0-8] \(|(?<!準)正常値|(?<!quasi-)\bnormal\b|資料なし|unreported|欠測 · 欠測|missing · missing/,
        );
        const details = textAndLinks(body.slice(0, start));
        assert.ok(details.includes(prefix ? '1-hour snowfall' : '1時間降雪量'));
        assert.ok(details.includes(prefix ? 'Snowfall by period' : '期間別の降雪量'));
        assert.ok(details.includes(prefix ? '3-hour snowfall' : '3時間降雪量'));
        assert.match(
          details,
          prefix ? /Season snowfall total[\s\S]*No snow phenomenon/ : /シーズン累積降雪量[\s\S]*積雪なし/,
        );
        for (const text of [
          '4 cm',
          'AQC 1 ' + (prefix ? '(quasi-normal, caution)' : '(準正常値・注意)'),
          '01:00 JST',
          origin + '/hourly-source',
        ])
          assert.ok(details.includes(text), text);
        assert.ok(
          body.slice(end).includes(localTime('2026-11-30 01:10 JST')) &&
            body.slice(end).includes(localTime('2026-11-30 01:11 JST')),
        );
        assert.ok(details.includes(prefix ? '8 (normal)' : '8 (正常値)'));
        if (latest.observation.snowDepth.quality === 1)
          assert.ok(details.includes(prefix ? '1 (unreported)' : '1 (資料なし)'));
      }
    }
  }
  await check(
    [
      '+12 cm',
      '-9 cm',
      '2026-11-27 00:00 JST',
      '2026-11-23 00:00 JST',
      '2026-11-30 00:00 JST',
      origin + '/sources/26',
      origin + '/sources/22',
      origin + '/sources/29',
    ],
    ['3日前比', '7日前比', '16 cm · 準正常値・注意'],
    ['3-day change', '7-day change', '16 cm · quasi-normal, caution'],
    ['参考値', '(estimate)', '観測で確認できた変化', 'Change between available observations'],
  );
  const [threeDays, sevenDays] = latest.snowDepthChanges;
  latest.snowDepthChanges = [
    { ...threeDays, value: 0, start: endpoint(26, 28, 8) },
    { ...sevenDays, value: null, start: endpoint(22, null, 8, 'no_phenomenon') },
  ];
  await check(['0 cm'], ['算出不可', '積雪なし'], ['Unavailable', 'No snow on the ground'], ['参考値', '(estimate)']);
  latest.snowDepthChanges[1] = { ...sevenDays, value: null, start: endpoint(22, 37, 4) };
  await check([], ['算出不可', '37 cm · 資料不足値'], ['Unavailable', '37 cm · insufficient data']);
  latest.snowDepthChanges[1] = { ...sevenDays, value: null, start: endpoint(22, 37, 4.5) };
  await check(['37 cm'], ['算出不可'], ['Unavailable']);

  const midPeriod = endpoint(27, 19, 5);
  latest.snowDepthChanges = [
    {
      ...threeDays,
      value: 28,
      start: endpoint(26, null, 1, 'missing'),
      zeroAssumedAt: 'start',
      observedSpan: { start: midPeriod, end, value: 9 },
    },
    { ...sevenDays, value: 28, start: endpoint(22, 0, 8) },
  ];
  await check(
    ['+9 cm', '2026-11-28 00:00 JST', origin + '/sources/27'],
    [
      '+28 cm（参考値）',
      '2026-11-27 00:00 JST · 欠測',
      '観測で確認できた変化',
      '19 cm · 準正常値・注意',
      '2026-11-23 00:00 JST · 0 cm',
    ],
    [
      '+28 cm (estimate)',
      '2026-11-27 00:00 JST · Missing',
      'Change between available observations',
      '19 cm · quasi-normal, caution',
      '2026-11-23 00:00 JST · 0 cm',
    ],
  );

  const missingEnd = endpoint(29, null, 1, 'missing');
  latest.observation.snowDepth = missingEnd.snowDepth;
  latest.snowDepthChanges = [
    {
      ...threeDays,
      value: -16,
      end: missingEnd,
      zeroAssumedAt: 'end',
      observedSpan: { start: threeDayStart, end: midPeriod, value: 3 },
    },
    {
      ...sevenDays,
      start: endpoint(22, null, 1, 'missing'),
      end: missingEnd,
      value: null,
      observedSpan: { start: endpoint(23, 30, 8), end: midPeriod, value: -11 },
    },
  ];
  await check(
    ['+3 cm', '-11 cm', '2026-11-24 00:00 JST', '2026-11-28 00:00 JST'],
    ['-16 cm（参考値）', '2026-11-30 00:00 JST · 欠測', '算出不可'],
    ['-16 cm (estimate)', '2026-11-30 00:00 JST · Missing', 'Unavailable'],
  );
});
