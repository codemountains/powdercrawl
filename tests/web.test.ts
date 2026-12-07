import assert from 'node:assert/strict';
import test from 'node:test';
import type { Metric, SnowData } from '@powdercrawl/snow-data/query';
import { createWebApp } from '../apps/worker/src/web';
import { cacheable } from '../apps/worker/src/web/cache';
import { discovery } from '../apps/worker/src/web/discovery';
import { guidePaths } from '../apps/worker/src/web/guide';
import { escapeHtml } from '../apps/worker/src/web/html';
import { preferredFormat } from '../apps/worker/src/web/http';
import { link } from '../apps/worker/src/web/model';
import { renderPage } from '../apps/worker/src/web/render';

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
  return JSON.parse(json);
}

test('staging excludes pages from search while allowing crawlers to read their headers', async () => {
  for (const NOINDEX of [true, false]) {
    const request = (path: string, init?: RequestInit) => app.request(origin + path, init, { DB: {}, NOINDEX });
    for (const path of ['/', '/en', '/methodology', '/robots.txt']) {
      const response = await request(path);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('x-robots-tag'), NOINDEX ? 'noindex, follow' : null);
      if (path === '/robots.txt') assert.match(await response.text(), /^Allow: \/$/m);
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
    }
  }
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
    assert.equal(href(/<a href="([^"]+)">(?:Markdownで読む|Read as Markdown)<\/a>/), pageUrl + '.md' + query);
    assert.equal(href(/<link rel="canonical" href="([^"]+)"/), pageUrl);
    assert.equal(structuredData(html).url, pageUrl);

    const markdown = await get(prefix + path + '.md' + query);
    assert.equal(markdown.status, 404);
    assert.equal(markdown.headers.get('Cache-Control'), 'no-store');
    assert.ok((await markdown.text()).includes('[HTML](' + pageUrl + query + ')'));
  }
});

test('every HTML page renders the landing page header and footer', async () => {
  const chrome = (html: string) =>
    ['header', 'footer'].map((tag) => html.match(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`))?.[0]);
  for (const prefix of ['', '/en']) {
    const [header, footer] = chrome(await (await get(prefix || '/')).text());
    assert.ok(header?.includes('https://github.com/codemountains/powdercrawl'));
    for (const path of [
      ...guidePaths.filter((path) => path !== '/'),
      '/unknown-page',
      '/stations/48141/hourly?hours=337',
    ]) {
      const html = await (await get(prefix + path)).text();
      const alternate = escapeHtml((prefix ? '' : '/en') + path);
      assert.deepEqual(
        chrome(html),
        [header!.replace(/(hreflang="[a-z]+" href=")[^"]*/g, '$1' + alternate), footer],
        prefix + path,
      );
      assert.ok(html.includes('<link rel="stylesheet" href="/site-header.css">'));
    }
  }
});

test('the footer opens the December 1 founding policies in both languages and formats without a database', async () => {
  for (const prefix of ['', '/en']) {
    const home = await (await get(prefix || '/')).text();
    const footer = home.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/)?.[1];
    assert.ok(footer);
    const links = new Map(
      Array.from(footer.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([^<]+)<\/a>/g), ([, href, label]) => [label, href]),
    );
    const contact = links.get(prefix ? 'Contact' : 'お問い合わせ');
    assert.equal(contact, prefix + '/privacy#contact');
    assert.equal(links.get(prefix ? 'Status' : 'ステータス'), 'https://status.powdercrawl.com/');
    const date = prefix ? 'Adopted December 1, 2026' : '2026年12月1日制定';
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
        assert.ok(body.includes(extension ? '\n\n' + date + '\n\n' : '<p class="data-description">' + date + '</p>'));
        assert.doesNotMatch(body, /改定のお知らせ|Notice of revised terms|最終更新日|Last updated/);
        const urls = Array.from(
          body.matchAll(extension ? /\]\((https:\/\/[^)]+)\)/g : /href="(https:\/\/[^"]+)"/g),
          ([, url]) => new URL(url).hostname,
        );
        assert.ok(
          urls.some((host) => host === source || host.endsWith('.' + source)),
          href + extension,
        );
        if (path === '/terms') {
          assert.ok(body.includes(prefix ? 'governed by the laws of Japan' : '日本法に準拠'));
          assert.ok(body.includes(prefix ? 'Japanese version prevails' : '日本語版が優先'));
          assert.ok(body.includes(prefix ? 'commercial purposes' : '商用を含め自由に利用'));
          assert.ok(body.includes(prefix ? 'figures calculated by Powdercrawl' : 'Powdercrawlが計算した'));
          assert.ok(body.includes(prefix ? 'other than gross negligence' : '重大な過失を除きます'));
          assert.ok(body.includes(prefix ? 'exclusive jurisdiction' : '専属的合意管轄'));
          assert.ok(body.includes('https://github.com/codemountains/powdercrawl/blob/main/LICENSE'));
        } else {
          assert.ok(body.includes(prefix ? 'citation link' : '引用リンク'));
          assert.ok(body.includes(prefix ? 'seven days' : '7日間'));
          assert.ok(body.includes(prefix ? 'Japanese version prevails' : '日本語版が優先'));
          assert.ok(body.includes(prefix ? 'inferred from IP addresses' : 'IPアドレスから推定されるおおよその所在地'));
          assert.ok(body.includes(prefix ? 'MCP request bodies' : 'MCPのリクエスト本文'));
          assert.ok(body.includes(prefix ? 'trade name' : '屋号'));
          assert.ok(body.includes('https://www.ppc.go.jp/'));
          const address = 'contact@powdercrawl.com';
          if (extension) {
            assert.ok(body.includes(`[${address}](mailto:${address})`));
          } else {
            const section = body.match(/<section\b[^>]*\bid="contact"[^>]*>([\s\S]*?)<\/section>/)?.[1];
            assert.ok(section?.includes(prefix ? 'connecting it to ChatGPT' : 'ChatGPTからの接続'));
            assert.ok(section?.includes(`href="mailto:${address}">${address}</a>`));
          }
        }
      }
    }
  }
});

test('llms.txt and both MCP guides link to the same agent skill', async () => {
  const path = '/agent-onboarding/SKILL.md';
  const markdownTarget = '](' + origin + path + ')';
  assert.ok((await (await get('/llms.txt')).text()).includes(markdownTarget));
  for (const guide of ['/docs/mcp', '/en/docs/mcp']) {
    const html = await (await get(guide)).text();
    assert.ok(html.includes('href="' + path + '"'));
    const markdown = await (await get(guide + '.md')).text();
    assert.ok(markdown.includes(markdownTarget));
  }
});

test('both MCP guides end by pointing to the status page in both formats', async () => {
  const status = 'https://status.powdercrawl.com/';
  for (const [guide, heading, label] of [
    ['/docs/mcp', '接続できない場合', 'ステータス'],
    ['/en/docs/mcp', 'If you cannot connect', 'Status'],
  ]) {
    const html = await (await get(guide)).text();
    const sections = html.split(/<h2>/);
    assert.ok(sections.at(-1)!.startsWith(heading + '</h2>'), guide);
    assert.ok(sections.at(-1)!.includes('<a href="' + status + '">' + label + '</a>'), guide);
    const markdown = await (await get(guide + '.md')).text();
    const last = markdown.split(/^## /m).at(-1)!;
    assert.ok(last.startsWith(heading + '\n'), guide + '.md');
    assert.ok(last.includes('[' + label + '](' + status + ')'), guide + '.md');
  }
});

test('methodology attributes official data and service rules to their respective chapters in both formats', async () => {
  for (const prefix of ['', '/en']) {
    const headings = prefix
      ? ['JMA observations and quality information', 'Powdercrawl calculations and display rules']
      : ['気象庁が公表する観測値と品質情報', 'Powdercrawlの計算・表示ルール'];
    for (const extension of ['', '.md']) {
      const response = await get(prefix + '/methodology' + extension);
      assert.equal(response.status, 200);
      const body = await response.text();
      const chapters = body.split(extension ? /^## (.+)$/m : /<h2>([^<]+)<\/h2>/);
      assert.deepEqual(
        chapters.filter((_, index) => index % 2 === 1),
        headings,
      );
      const [, , official, , service] = chapters;
      const subheading = extension ? /^### /m : /<h3>/;
      assert.match(official, subheading);
      assert.match(service, subheading);
      assert.match(official, /csv_dl_readme\.html/);
      assert.match(official, prefix ? /No snow on the ground.*\(--\)/ : /積雪なし.*現象なし（--）/);
      assert.doesNotMatch(service, /csv_dl_readme\.html/);
      assert.match(
        official,
        extension
          ? /^\| 5 \| (?:準正常値|Quasi-normal) \|$/im
          : /<th scope="row">5<\/th><td>(?:準正常値|Quasi-normal)<\/td>/i,
      );
      assert.match(service, /lastValidObservedAt/);
      assert.match(service, /120\s*(?:分|minutes)/);
      assert.match(service, prefix ? /rankings?/i : /ランキング/);
    }
  }
});

test('both landing pages expose the headline, title, localized station search and discovery links', async () => {
  for (const prefix of ['', '/en']) {
    const home = prefix || '/';
    const html = await (await get(home)).text();
    assert.match(html, /<title>Powdercrawl \| Find your next powder day<\/title>/);
    assert.match(
      html,
      /<h1 lang="en"><span class="headline-line">Find your next <em>powder day\.<\/em><\/span>\s+<span class="headline-line">Explore fresh snowfall across Japan\.<\/span><\/h1>/,
    );
    const website = structuredData(html);
    assert.equal(website['@type'], 'WebSite');
    assert.equal(website.name, 'Powdercrawl');
    assert.equal(
      website.description,
      prefix
        ? 'How many centimeters of fresh snow fell, and where? Ask your AI agent to quickly find a spot you’ll want to ski or ride.'
        : '新雪は、どこに何cm降った？AI エージェントに聞けば、滑りたい場所がすぐ見つかる。',
    );
    assert.ok(html.includes('<meta name="description" content="' + website.description + '">'));
    assert.ok(html.includes('<meta property="og:description" content="' + website.description + '">'));
    const trigger = html.match(/<button\b[^>]*\bpopovertarget="([^"]+)"[^>]*>[\s\S]*?<\/button>/);
    const popupId = trigger?.[1];
    assert.ok(popupId, 'connection dropdown on ' + home);
    const options = html.match(/<ul\b[^>]*\bpopover="auto"[^>]*>[\s\S]*?<\/ul>/)?.[0];
    assert.ok(options?.includes('id="' + popupId + '"'));
    const connectLabel = prefix ? 'Connect Powdercrawl' : 'Powdercrawl に接続';
    assert.ok(trigger[0].includes(connectLabel));
    const beforeLabel = trigger[0].split(connectLabel)[0];
    assert.deepEqual(
      [...beforeLabel.matchAll(/<img\b[^>]*\balt="([^"]+)"/g)].map((match) => match[1]),
      ['OpenAI', 'Claude', 'Muse'],
    );
    assert.doesNotMatch(options, /<a\b|\bonclick=/);
    const buttons = options.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    assert.equal(buttons.length, 1);
    const [setup] = buttons;
    assert.ok(setup.includes(prefix ? 'Connect with your AI agent' : 'AI エージェントで接続'));
    assert.match(setup, /<svg\b[^>]*aria-hidden="true"/);
    assert.doesNotMatch(setup, /\bdisabled\b/);
    const form = html
      .match(/<form\b[^>]*>[\s\S]*?<\/form>/g)
      ?.find((markup) => markup.slice(0, markup.indexOf('>')).includes('action="' + prefix + '/stations"'));
    assert.ok(form, 'station search on ' + home);
    assert.match(form, /method="get"/i);
    assert.match(form, /<input\b[^>]*\bname="q"/);
    assert.match(form, /<button\b[^>]*\btype="submit"/);

    for (const path of ['/stations', '/regions']) assert.ok(html.includes('href="' + prefix + path + '"'));
  }
});

test('connection menus omit invalid URLs and only use the Muse URL for the page language', async () => {
  const chatgpt = 'https://chatgpt.example/plugins/powdercrawl';
  const claude = 'https://claude.example/connectors/powdercrawl';
  const museJa = 'https://muse.example/?prompt=%E9%9B%AA&from=menu';
  const museEn = 'https://muse.example/?prompt=fresh%20snow&from=menu';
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
  }
});

test('both landing pages show GETTING STARTED before the same FAQ groups and answers in HTML and Markdown', async () => {
  for (const prefix of ['', '/en']) {
    const html = await (await get(prefix || '/')).text();
    const markdownPath = prefix + '/.md';
    assert.ok(html.includes('href="' + markdownPath + '"'));
    const response = await get(markdownPath);
    assert.equal(response.headers.get('content-type'), 'text/markdown; charset=utf-8');
    const markdown = await response.text();
    const formerHeading = prefix ? 'Explore snow observations' : '観測データを調べる';
    assert.ok(!markdown.includes(formerHeading));
    const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1];
    assert.ok(main);
    assert.doesNotMatch(main, /japan-snow-map\.svg/);
    assert.ok(!main.replace(/<[^>]+>/g, '').includes(formerHeading));

    const htmlHeadings = main.match(/<h2\b[^>]*>[\s\S]*?<\/h2>/g) ?? [];
    const [gettingStarted, faqHeading] = htmlHeadings.slice(-2);
    assert.match(gettingStarted, /\bid="getting-started-heading"/);
    assert.equal(
      gettingStarted
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
      'GETTING STARTED Find fresh snow with your AI agent.',
    );
    assert.match(
      gettingStarted,
      /<span\b[^>]*>Find fresh snow<\/span>\s*<span\b[^>]*>with your <em>AI agent\.<\/em><\/span>/,
    );
    assert.match(faqHeading, />FAQ<\/h2>/);
    assert.deepEqual(markdown.match(/^## .+$/gm)?.slice(-2), ['## GETTING STARTED', '## FAQ']);
    const setup = markdown.split('## GETTING STARTED\n')[1].split('## FAQ\n')[0];
    assert.equal(setup.trim().split('\n\n')[0], 'Find fresh snow with your AI agent.');
    const skillUrl = origin + '/agent-onboarding/SKILL.md';
    assert.equal(
      setup.trim().split('\n\n')[1],
      prefix
        ? 'Copy the text below and paste it into your AI agent.'
        : '次のプロンプトをコピーして、AI エージェントに貼り付けてください。',
    );
    assert.ok(
      setup.includes(prefix ? `Read and follow ${skillUrl}` : `${skillUrl} を読み、記載の手順に従ってください。`),
    );

    const faq = main.match(/<section\b[^>]*class="home-faq"[^>]*>([\s\S]*?)<\/section>/)?.[1];
    assert.ok(faq);
    const categories = [...faq.matchAll(/<h3\b[^>]*>([^<]+)<\/h3>/g)];
    assert.deepEqual(
      categories.map((match) => match[1]),
      ['Overview', 'Snow Data'],
    );
    const overview = faq.slice(categories[0].index, categories[1].index);
    assert.equal(overview.match(/<details\b/g)?.length, 3);
    const disclosures = faq.match(/<details\b[^>]*>[\s\S]*?<\/details>/g) ?? [];
    const topics = prefix
      ? [/Powdercrawl/i, /^What is AI-Ready Snow Data\?$/, /^Is Powdercrawl free to use\?$/, /snow depth/i, /update/i]
      : [
          /Powdercrawl/,
          /^AI-Ready Snow Data とは？$/,
          /^無料で使えますか？$/,
          /^積雪深と降雪量はどう違いますか？$/,
          /更新/,
        ];
    assert.equal(disclosures.length, topics.length);
    const markdownText = escapeHtml(markdown);
    const headings = ['## FAQ', '### Overview'];
    for (const [index, disclosure] of disclosures.entries()) {
      const question = disclosure.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/)?.[1];
      assert.ok(question);
      const title = question.replace(/<[^>]+>/g, '').trim();
      assert.match(title, topics[index]);
      if (index === 3) headings.push('### Snow Data');
      headings.push('#### ' + title);
      const paragraph = disclosure.match(/<p\b[^>]*>([\s\S]*?)<\/p>/)?.[1];
      assert.ok(paragraph);
      const answer = paragraph
        .replace(/<a\b[^>]*>[\s\S]*?<\/a>/g, '')
        .replace(/<[^>]+>/g, '')
        .trim();
      assert.ok(answer && markdownText.includes(answer), 'Markdown answer to ' + title);
    }
    const faqStart = markdownText.indexOf('## FAQ\n');
    assert.ok(faqStart >= 0);
    assert.deepEqual(markdownText.slice(faqStart).match(/^#+ .+$/gm), headings);
    for (const path of ['/rankings/snowfall/24h', '/stations']) {
      const target = prefix + path;
      assert.ok(overview.includes('href="' + target + '"'), target);
      assert.ok(markdown.includes('](' + origin + target + ')'), target);
    }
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
    const controls = chat.match(/<button\b[^>]*>/g) ?? [];
    assert.equal(controls.length, 1);
    assert.match(controls[0], /\bdata-chat-pause\b/);
    for (const text of [chat, markdown]) {
      assert.match(text, prefix ? /conversation examples|example ChatGPT conversations/i : /会話例/);
      assert.ok(
        text.includes(prefix ? 'These conversations use sample snow readings.' : '会話例の観測値はサンプルです。'),
      );
    }
    assert.match(chat, /<div\b[^>]*\bdata-nosnippet\b[^>]*>\s*<article data-chat-scene/);
    assert.match(chat, /data-chat-composer\b[^>]*\bhidden\b/);
    assert.match(chat, /<strong data-chat-draft-mention><\/strong><span data-chat-draft-text><\/span>/);
    const scenes = chat.match(/<article\b[^>]*\bdata-chat-scene\b[^>]*>[\s\S]*?<\/article>/g) ?? [];
    const paths = [
      '/stations/48141',
      '/regions/nagano/rankings/snowfall/6h',
      '/stations/16217/hourly',
      '/stations/31482',
    ];
    assert.equal(scenes.length, paths.length);
    const tohokuScene = scenes[3];
    assert.match(tohokuScene, prefix ? /Hakk[oō]da/ : /八甲田/);
    assert.match(tohokuScene, prefix ? /Sukayu/ : /酸ケ湯/);
    const rankedAmounts = [
      [65, 58, 54, 47, 42],
      [34, 27, 21],
      [10, 8, 7],
      [72, 64, 53],
    ];
    const markdownText = escapeHtml(markdown);
    const markdownRows = markdownText.split('\n').filter((line) => /^\d+\. /.test(line));
    const expectedRows = [];
    for (const [index, scene] of scenes.entries()) {
      assert.doesNotMatch(scene.slice(0, scene.indexOf('>')), /\bhidden\b/);
      const prompts = [...scene.matchAll(/<span data-chat-prompt>([^<]+)<\/span>/g)];
      const answers = [...scene.matchAll(/<[^>]*\bdata-chat-answer\b[^>]*>\s*<p>(.*?)<\/p>/g)];
      assert.equal(prompts.length, 2);
      assert.equal(answers.length, 2);
      for (const [, message] of [...prompts, ...answers]) {
        assert.ok(markdownText.includes(message.replace(/<[^>]+>/g, '')), message);
      }
      const ranking = scene.match(/<ol\b[^>]*>([\s\S]*?)<\/ol>/)?.[1];
      assert.ok(ranking, 'each conversation should have a numbered snowfall ranking');
      const rows = [...ranking.matchAll(/<li><span>([^<]+)<\/span><b>(\d+) cm<\/b><\/li>/g)];
      assert.deepEqual(
        rows.map((row) => Number(row[2])),
        rankedAmounts[index],
      );
      expectedRows.push(...rows.map(([, label, amount], rank) => rank + 1 + '. ' + label + ' — ' + amount + ' cm'));
      const path = prefix + paths[index];
      assert.ok(scene.includes('href="' + path + '"'), path);
      assert.ok(markdown.includes('](' + origin + path + ')'), path);
    }
    assert.deepEqual(markdownRows, expectedRows);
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

test('edge cache admits only supported data paths and query variants', () => {
  const canCache = (path: string) => {
    const url = new URL(path, origin);
    return cacheable(url.pathname, url);
  };
  assert.ok(canCache('/stations/48141/hourly?hours=336'));
  assert.ok(canCache('/rankings'));
  assert.ok(canCache('/stations/48141/daily?days=30'));
  assert.ok(!canCache('/stations/48141/daily?days=31'));
  assert.ok(canCache('/rankings/snowfall/24h?limit=10'));
  assert.ok(canCache('/regions/nagano/rankings/snowfall/24h?limit=100'));
  assert.ok(!canCache('/stations?q=Hakuba'));
  assert.ok(!canCache('/stations/48141/hourly?hours=1234'));
  assert.ok(!canCache('/stations/48141?__pc_format=markdown'));
});

test('sitemap includes fixed localized station, history and regional ranking URLs', async () => {
  const data = {
    listStations: async () => [station, { id: '11001', elements: ['precipitation'] }],
    regions: async () => [{ id: 'nagano', snowCount: 1 }],
  } as unknown as SnowData;
  const xml = await (await discovery('/sitemap.xml', origin, data))!.text();
  for (const prefix of ['', '/en']) {
    for (const path of [
      '/stations/48141',
      '/stations/48141/hourly',
      '/stations/48141/daily',
      '/stations/48141/statistics',
      '/regions/nagano',
      '/rankings',
      '/rankings/snowfall/72h',
      '/regions/nagano/rankings/snowfall/3h',
    ]) {
      assert.ok(xml.includes('<loc>' + origin + prefix + path + '</loc>'));
    }
  }
  assert.ok(xml.includes('/stations/11001/daily</loc>'));
  assert.ok(!xml.includes('/stations/11001/statistics</loc>'));
  for (const path of ['/llms.txt', '/robots.txt']) {
    assert.ok((await (await discovery(path, origin, data))!.text()).includes(origin + '/sitemap.xml'));
  }
});

test('indexes describe collections and reproduce station search conditions in both formats', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  t.mock.method(SnowData.prototype, 'listStations', async () => []);
  t.mock.method(SnowData.prototype, 'regions', async () => [
    { id: 'chubu', name: '中部地方', count: 1, snowCount: 1 },
    { id: 'nagano', name: '長野県', count: 1, snowCount: 1 },
  ]);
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
        const message = prefix ? 'There are no eligible snowfall readings' : '順位付けできる降雪量はありません';
        assert.ok(html.includes(message) && md.includes(message));
        for (const area of ['', '/regions/chubu', '/regions/nagano']) {
          const ranking = prefix + area + '/rankings/snowfall/24h';
          assert.ok(html.includes('href="' + ranking + '"'), ranking);
          assert.ok(md.includes('](' + origin + ranking + ')'), ranking);
        }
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
    assert.doesNotMatch(main, /role="search"|<input\b[^>]*\bname="q"/);
    const beforeRows = main.split('<table')[0];
    assert.ok(beforeRows.includes('href="' + path + '.md' + escapeHtml(query) + '"'));
    assert.ok(beforeRows.includes('href="' + prefix + '/methodology"'));
    const visible = main.replace(/<[^>]+>/g, '');
    const md = await (await get(path + '.md' + query)).text();
    for (const text of [visible, md]) {
      assert.ok(text.includes(term), 'visible search term');
      assert.ok(text.includes(prefix ? 'Chubu' : '中部地方'), 'selected area');
      assert.ok(text.includes(prefix ? 'No stations match' : '該当する観測所はありません'));
    }
    assert.ok(md.split('\n|')[0].includes('](' + origin + path + query + ')'));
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
    const time = (minute: number) => new Date(Date.UTC(2026, 10, 30, index, minute)).toISOString();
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
    ['/en', 'No snow on the ground', 'missing', '8 (normal)', '1 (unreported)'],
  ]) {
    for (const accept of ['text/html', 'text/markdown']) {
      const response = await get(prefix + '/stations/48141/hourly?hours=3', { accept });
      assert.equal(response.status, 200);
      const body = await response.text();
      const hourly = prefix ? '1-hour snowfall' : '1時間降雪量';
      assert.ok(body.includes(hourly));
      assert.doesNotMatch(body, /公式\d+時間降雪量|official \d+-hour snowfall/i);
      const isHtml = accept === 'text/html';
      if (isHtml) {
        const dataset = structuredData(body);
        assert.equal(dataset['@type'], 'Dataset');
        assert.equal(dataset.spatialCoverage.identifier, station.id);
        assert.equal(dataset.temporalCoverage, observations[0].observedAt + '/' + observations[2].observedAt);
        assert.deepEqual(
          dataset.variableMeasured.map((v: { name: string }) => v.name),
          ['Snow depth', '1-hour snowfall', '24-hour snowfall'],
        );
        assert.ok(dataset.variableMeasured.every((v: { unitText: string }) => v.unitText === 'cm'));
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
            const time = (9 + i).toString().padStart(2, '0') + ':' + minute + ':00 JST';
            assert.ok(row.includes(time), time);
          }
        }
        const text = row.replace(/<[^>]+>/g, '');
        assert.doesNotMatch(text, /\d+(?:分前| minutes? ago)/);
        for (const value of values) assert.ok(text.includes(value), value);
      }
    }
  }
});

test('station tables consistently date each hourly metric using its own source time', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  const csvTime = '2026-12-02T14:00:00.000Z';
  const nextHour = '2026-12-02T15:00:00.000Z';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-02T17:00:00Z') });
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
      assert.doesNotMatch(html + md, /\d+(?:分前| minutes? ago)/);
    }
    latest.mock.restore();
  }
});

test('midnight precipitation shows the preceding reporting date on latest and hourly pages', async (t) => {
  const { SnowData, precipitationHours } = await import('@powdercrawl/snow-data/query');
  const observedAt = '2026-11-29T15:00:00.000Z'; // Nov 30 at 00:00 JST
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
        assert.ok(report.includes('2026-11-29 JST'));
        assert.ok(report.includes('9.5 mm'));
        assert.ok(plain.includes(prefix ? 'Nov 30, 2026 00:00 JST' : '2026年11月30日 00:00 JST'));
      }
    }
  }
});

test('station details show signed changes, exact JST comparison times, source links and endpoint quality', async (t) => {
  const { SnowData } = await import('@powdercrawl/snow-data/query');
  const endpoint = (day: number, value: number | null, quality: number, state: Metric['state'] = 'observed') => ({
    observedAt: new Date(Date.UTC(2026, 10, day, 15)).toISOString(),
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
        observedAt: '2026-11-29T16:00:00.000Z',
        fetchedAt: '2026-11-29T16:10:00.000Z',
        publishedAt: '2026-11-29T16:11:00.000Z',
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
    for (const [prefix, labels] of [
      ['', ja],
      ['/en', en],
    ] as const) {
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
        for (const expected of [...values, ...labels]) {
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
        assert.doesNotMatch(responseText, /公式(?:\d+時間)?降雪量|official (?:\d+-hour )?snowfall/i);
        for (const text of [
          '4 cm',
          'AQC 1 ' + (prefix ? '(quasi-normal, caution)' : '(準正常値・注意)'),
          '01:00 JST',
          origin + '/hourly-source',
        ])
          assert.ok(details.includes(text), text);
        assert.ok(
          body.slice(end).includes('2026-11-30 01:10:00 JST') && body.slice(end).includes('2026-11-30 01:11:00 JST'),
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
      '2026-11-27 00:00:00 JST',
      '2026-11-23 00:00:00 JST',
      '2026-11-30 00:00:00 JST',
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
    ['+9 cm', '2026-11-28 00:00:00 JST', origin + '/sources/27'],
    [
      '+28 cm（参考値）',
      '2026-11-27 00:00:00 JST · 欠測',
      '観測で確認できた変化',
      '19 cm · 準正常値・注意',
      '2026-11-23 00:00:00 JST · 0 cm',
    ],
    [
      '+28 cm (estimate)',
      '2026-11-27 00:00:00 JST · missing',
      'Change between available observations',
      '19 cm · quasi-normal, caution',
      '2026-11-23 00:00:00 JST · 0 cm',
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
    ['+3 cm', '-11 cm', '2026-11-24 00:00:00 JST', '2026-11-28 00:00:00 JST'],
    ['-16 cm（参考値）', '2026-11-30 00:00:00 JST · 欠測', '算出不可'],
    ['-16 cm (estimate)', '2026-11-30 00:00:00 JST · missing', 'Unavailable'],
  );
});
