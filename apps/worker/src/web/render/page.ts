import { jma } from '@powdercrawl/snow-data/jma/source';
import { renderHome } from '../home/render';
import { type Closing, type Locale, link, localPath, type Page, statusPageUrl, translator } from '../model';
import { canonicalPageUrl, markdownPath } from '../routes';
import { anchor as a, escapeHtml, renderCell } from './html';
import { icon } from './icons';
import { renderMarkdown } from './markdown';
import { linkList, renderSection } from './sections';
import { renderSiteHeader } from './site-header';
import { css } from './style';

function renderMain(page: Page, lang: Locale, closing: Closing) {
  if (page.home) return renderHome(page.home, lang);
  const t = translator(lang);
  const sections = page.sections.map((section) => renderSection(section, page.title, lang)).join('');
  const { facts, navigation } = page.dataView ?? {};
  // Every page keeps its heading for the content and closes with its other representation.
  const handoff = '<p class="data-format">' + escapeHtml(closing.lead) + a(closing.link) + '</p>';
  const context = facts?.length
    ? '<dl class="data-facts">' +
      facts
        .map(
          ({ label, value }) => '<div><dt>' + escapeHtml(label) + '</dt><dd>' + renderCell(value, lang) + '</dd></div>',
        )
        .join('') +
      '</dl>'
    : '';
  const views = navigation?.length
    ? '<nav class="data-views" aria-label="' +
      t('関連するデータ', 'Related data') +
      '">' +
      linkList(navigation, 'data-controls') +
      '</nav>'
    : '';
  // Error pages list facts about the request but keep the guide's narrow column.
  const pageClass = page.dataView && !page.status ? 'wrap data-page' : 'wrap data-page guide-page';
  const lead = page.lead && page.description.startsWith(page.lead) ? page.lead : '';
  const rest = page.description.slice(lead.length).trim();
  return (
    '<div class="' +
    pageClass +
    '"><h1>' +
    escapeHtml(page.title) +
    '</h1>' +
    (lead ? '<p class="data-lead">' + escapeHtml(lead) + '</p>' : '') +
    (rest ? '<p class="data-description">' + escapeHtml(rest) + '</p>' : '') +
    context +
    views +
    '<div class="data-sections">' +
    sections +
    '</div>' +
    handoff +
    '</div>'
  );
}

export function renderPage(page: Page, path: string, url: URL, lang: Locale, markdown: boolean) {
  const t = translator(lang);
  const here = localPath(path, lang);
  // Even an unrecognized pathname beginning with // belongs to the current site.
  const viewHref = (pathname: string) => (pathname.startsWith('//') ? url.origin + pathname : pathname) + url.search;
  const mdPath = viewHref(markdownPath(path, lang));
  const canonical = canonicalPageUrl(path, url, lang);
  const otherLang = lang === 'ja' ? 'en' : 'ja';
  const alternate = viewHref(localPath(path, otherLang));
  const l = (ja: string, en: string, target: string) => link(t(ja, en), localPath(target, lang));
  const method = l('指標と品質', 'Metrics and quality', '/methodology');
  // Stated as facts rather than instructions, so they read the same to a person and to an AI reading the page.
  // Markdown names the page URL to cite; HTML names the Markdown version by the page's title.
  const name = page.home ? 'Powdercrawl' : page.title;
  const closing: Closing = markdown
    ? { lead: t('このページのURL：', 'Page URL: '), link: link(name, viewHref(here)) }
    : {
        lead: t('このページの Markdown 版：', 'Markdown version of this page: '),
        link: link(name + t('（Markdown）', ' (Markdown)'), mdPath),
      };
  // The methodology link closes the facts, so the page explains its figures before showing them.
  const shown: Page =
    page.dataView && !page.status
      ? {
          ...page,
          dataView: {
            ...page.dataView,
            facts: [...(page.dataView.facts ?? []), { label: t('指標の見方', 'Reading the figures'), value: method }],
          },
        }
      : page;
  if (markdown) return renderMarkdown(shown, url, lang, closing);

  const schemaType = page.dataView?.schemaType ?? (page.dataset ? 'Dataset' : page.home ? 'WebSite' : 'WebPage');
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': schemaType,
    name: page.home ? 'Powdercrawl' : page.title,
    // Google requires a Dataset description of 50 to 5,000 characters. Naming JMA as the source and Powdercrawl as the editor
    // follows the JMA attribution practice and keeps even the shortest page description above that minimum.
    description:
      schemaType === 'Dataset'
        ? page.description +
          t(
            '出典は気象庁で、Powdercrawlが気象庁のデータを編集・加工して作成しています。',
            ' Source: Japan Meteorological Agency (JMA), edited and processed by Powdercrawl.',
          )
        : page.description,
    url: page.dataView && !page.status ? url.origin + here + url.search : canonical,
    inLanguage: lang,
    ...(page.dataset
      ? {
          isBasedOn: jma,
          creator: { '@type': 'Organization', name: 'Powdercrawl' },
          // The terms section that lets anyone reuse the figures, including commercially.
          license: url.origin + localPath('/terms', lang) + '#reuse',
          ...page.dataset,
        }
      : {}),
  };
  const json = JSON.stringify(jsonLd).replace(/</g, '\\u003c');
  // The home page and the usage guide offer prompts to copy and AI clients to open.
  const connect = page.home || page.sections.some((section) => section.prompt || section.clients?.length);
  const title = escapeHtml(
    page.home ? 'Powdercrawl | ' + page.title.replace(/\.$/, '') : page.title + ' | Powdercrawl',
  );
  const description = escapeHtml(page.description);
  const imageUrl = escapeHtml(url.origin + '/powdercrawl-og.png');
  const imageAlt = t('雪の結晶のアイコンと「Powdercrawl」の文字', 'Snowflake icon beside the word Powdercrawl');
  const socialMeta = `<meta property="og:type" content="website">
    <meta property="og:title" content="${title}">
    <meta property="og:description" content="${description}">
    <meta property="og:url" content="${escapeHtml(canonical)}">
    <meta property="og:image" content="${imageUrl}">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta property="og:image:alt" content="${imageAlt}">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:image" content="${imageUrl}">
    <meta name="twitter:image:alt" content="${imageAlt}">`;
  const hreflangs = (['ja', 'en'] as const)
    .map(
      (language) =>
        '<link rel="alternate" hreflang="' +
        language +
        '" href="' +
        escapeHtml(canonicalPageUrl(path, url, language)) +
        '">',
    )
    .join('');
  const themeButton = (value: string, symbol: 'sun' | 'moon' | 'monitor', label: string) =>
    `<button type="button" value="${value}" title="${label}" aria-label="${label}">${icon(symbol)}</button>`;
  const footer = `<div class="foot"><b>Powdercrawl</b><ul class="pills">
    <li>${a(l('利用規約', 'Terms of Use', '/terms'))}</li>
    <li>${a(l('プライバシーポリシー', 'Privacy Policy', '/privacy'))}</li>
    <li>${a(l('お問い合わせ', 'Contact', '/privacy#contact'))}</li>
    <li><a href="https://github.com/codemountains/powdercrawl" target="_blank" rel="noopener" aria-label="${t('Powdercrawl の GitHub リポジトリ', 'Powdercrawl on GitHub')}"><img src="/clients/github.svg" alt="" width="16" height="16">GitHub${icon('external')}</a></li>
  </ul></div>
  <div class="foot foot-tools">
    <div class="site-status"><a href="${escapeHtml(statusPageUrl)}" target="_blank" rel="noopener">${t('ステータス', 'Status')}</a></div>
    <div class="site-theme" role="group" aria-label="${t('表示モード', 'Appearance')}" hidden>
      ${themeButton('light', 'sun', t('ライトモード', 'Light mode'))}
      ${themeButton('dark', 'moon', t('ダークモード', 'Dark mode'))}
      ${themeButton('system', 'monitor', t('システム設定に従う', 'Use system setting'))}
    </div>
  </div>`;
  return (
    '<!doctype html><html lang="' +
    lang +
    '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    // Apply a saved choice before the first paint. Without storage the CSS follows the system.
    '<meta name="color-scheme" content="light dark">' +
    '<script>try{const theme=localStorage.getItem("powdercrawl-theme");if(theme==="dark"||theme==="light")document.documentElement.dataset.theme=theme}catch{}</script><title>' +
    title +
    '</title><meta name="description" content="' +
    description +
    '"><link rel="canonical" href="' +
    escapeHtml(canonical) +
    '">' +
    hreflangs +
    socialMeta +
    '<link rel="icon" type="image/png" sizes="256x256" href="/powdercrawl-icon.png">' +
    '<link rel="icon" type="image/svg+xml" sizes="any" media="(prefers-reduced-motion: no-preference)" href="/powdercrawl-icon.svg">' +
    // iOS fills a transparent home screen icon with black, so this copy sits on white.
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">' +
    '<link rel="alternate" type="text/markdown" href="' +
    escapeHtml(mdPath) +
    '"><style>' +
    css +
    '</style><link rel="stylesheet" href="/site-header.css">' +
    (connect ? '<link rel="stylesheet" href="/connect.css">' : '') +
    (page.home
      ? '<link rel="preload" href="/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/home.css"><link rel="stylesheet" href="/home-chat.css"><link rel="stylesheet" href="/home-depth.css"><link rel="stylesheet" href="/home-faq.css">'
      : '<link rel="stylesheet" href="/data-pages.css">') +
    '<script defer src="/site-header.js"></script>' +
    (connect ? '<script defer src="/connect.js"></script>' : '') +
    (page.home
      ? '<script type="module" src="/home-search.js"></script><script defer src="/home-chat.js"></script><script defer src="/home-depth.js"></script><script type="module" fetchpriority="low" src="/home-scene.js"></script><script type="module" fetchpriority="low" src="/home-snowflake.js"></script>'
      : '') +
    '<script type="application/ld+json">' +
    json +
    '</script></head><body><a class="skip" href="#main">' +
    t('本文へ', 'Skip to content') +
    '</a>' +
    renderSiteHeader(lang, alternate) +
    '<main id="main">' +
    renderMain(shown, lang, closing) +
    '</main><footer>' +
    footer +
    '</footer></body></html>'
  );
}
