import { jma } from '@powdercrawl/snow-data/jma/source'
import { renderHome } from './home'
import { renderHomeHeader } from './home-header'
import { homeIcon } from './home-icons'
import { anchor as a, escapeHtml } from './html'
import { renderMarkdown } from './markdown'
import { linkList, renderCell, renderSection } from './sections'
import { css } from './style'
import { link, localPath, type Link, type Locale, type Page } from './model'

function renderMain(page: Page, lang: Locale, formats: Link[]) {
  if (page.home) return renderHome(page.home, page.description, lang)
  const sections = page.sections.map(section => renderSection(section, page, lang)).join('')
  if (!page.dataView) {
    const heading = '<h1>' + escapeHtml(page.title) + '</h1><p>' + escapeHtml(page.description) + '</p>'
    return '<div class="intro"><div class="wrap">' + heading + '</div></div><div class="wrap">' + sections +
      '<section aria-label="' + (lang === 'ja' ? '形式と参照先' : 'Formats and references') + '">' + linkList(formats) + '</section></div>'
  }
  const { facts, navigation, heading: dataHeading } = page.dataView
  const title = dataHeading
    ? '<span class="view-name">' + escapeHtml(dataHeading.label) + '</span> ' + escapeHtml(dataHeading.subject)
    : escapeHtml(page.title)
  const [markdown, methodology] = formats
  const references = '<div class="data-references"><a href="' + escapeHtml(markdown.href) + '">' + homeIcon('terminal') +
    escapeHtml(markdown.label) + '</a>' + a(methodology) + '</div>'
  const context = facts?.length ? '<dl class="data-facts">' + facts.map(({ label, value }) =>
    '<div><dt>' + escapeHtml(label) + '</dt><dd>' + renderCell(value, lang) + '</dd></div>').join('') + '</dl>' : ''
  const views = navigation?.length ? '<nav class="data-views wrap" aria-label="' + (lang === 'ja' ? '関連するデータ' : 'Related data') + '">' +
    linkList(navigation, 'data-controls') + '</nav>' : ''
  return '<div class="data-intro"><div class="wrap data-summary"><div class="data-heading"><h1>' + title + '</h1><p>' +
    escapeHtml(page.description) + '</p>' + references + '</div>' + context + '</div></div>' + views +
    '<div class="wrap data-sections">' + sections + '</div>'
}

export function renderPage(page: Page, path: string, url: URL, lang: Locale, markdown: boolean) {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const here = localPath(path, lang)
  const mdPath = (path === '/' ? (lang === 'ja' ? '/.md' : '/en/.md') : here + '.md') + url.search
  const canonical = url.origin + here
  const otherLang = lang === 'ja' ? 'en' : 'ja'
  const alternate = localPath(path, otherLang) + url.search
  const l = (ja: string, en: string, target: string) => link(t(ja, en), localPath(target, lang))
  const method = l('指標と品質', 'Metrics and quality', '/methodology')
  const formatLink = markdown
    ? link(page.dataView ? t('この条件のHTML', 'HTML for this view') : 'HTML', here + url.search)
    : link(page.dataView ? t('Markdownで読む', 'Read as Markdown') : 'Markdown', mdPath)
  const formats = page.dataView ? [formatLink, method] : [formatLink]
  if (markdown) return renderMarkdown(page, url, lang, formats)

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': page.dataView?.schemaType ?? (page.dataset ? 'Dataset' : page.home ? 'WebSite' : 'WebPage'),
    name: page.home ? 'Powdercrawl' : page.title,
    description: page.description,
    url: page.dataView ? canonical + url.search : canonical,
    inLanguage: lang,
    ...(page.dataset ? { isBasedOn: jma, creator: { '@type': 'Organization', name: 'Powdercrawl' }, ...page.dataset } : {}),
  }
  const json = JSON.stringify(jsonLd).replace(/</g, '\\u003c')
  const title = escapeHtml(page.title) + ' | Powdercrawl'
  const description = page.description + t(' 日本の新雪を探すための積雪観測データ。', ' Japanese snow observations for powder hunting.')
  const hreflangs = (['ja', 'en'] as const).map(language => '<link rel="alternate" hreflang="' + language + '" href="' + escapeHtml(url.origin + localPath(path, language)) + '">').join('')
  const nav = [l('観測所', 'Stations', '/stations'), l('地域', 'Regions', '/regions'), l('ランキング', 'Rankings', '/rankings')]
  const footer = `<ul class="pills">
    <li>${a(l('利用規約', 'Terms of Use', '/terms'))}</li>
    <li>${a(l('プライバシーポリシー', 'Privacy Policy', '/privacy'))}</li>
    <li><a>${t('お問い合わせ', 'Contact')}</a></li>
  </ul>`
  const header = page.home ? renderHomeHeader(lang, alternate) :
    '<header><div class="wrap"><a class="brand" href="' + localPath('/', lang) + '"><picture><source media="(prefers-reduced-motion: no-preference)" srcset="/powdercrawl-icon.svg">' +
    '<img src="/powdercrawl-icon.png" width="32" height="32" alt=""></picture>Powdercrawl</a><nav aria-label="' + t('メインナビゲーション', 'Main navigation') + '">' + nav.map(a).join('') +
    '<a class="lang" lang="' + otherLang + '" hreflang="' + otherLang + '" href="' + escapeHtml(alternate) + '">' + t('English', '日本語') + '</a></nav></div></header>'
  return '<!doctype html><html lang="' + lang + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' +
    title + '</title><meta name="description" content="' + escapeHtml(description) + '"><link rel="canonical" href="' + escapeHtml(canonical) + '">' + hreflangs +
    '<link rel="icon" type="image/png" sizes="256x256" href="/powdercrawl-icon.png">' +
    '<link rel="icon" type="image/svg+xml" sizes="any" media="(prefers-reduced-motion: no-preference)" href="/powdercrawl-icon.svg">' +
    '<link rel="alternate" type="text/markdown" href="' + escapeHtml(mdPath) + '"><style>' + css + '</style>' +
    (page.dataView ? '<link rel="stylesheet" href="/data-pages.css">' : '') +
    (page.home ? '<link rel="stylesheet" href="/home.css"><link rel="stylesheet" href="/home-header.css"><link rel="stylesheet" href="/home-chat.css"><link rel="stylesheet" href="/home-faq.css"><script defer src="/home-header.js"></script><script type="module" src="/home-search.js"></script><script defer src="/home-chat.js"></script>' : '') + '<script type="application/ld+json">' +
    json + '</script></head><body><a class="skip" href="#main">' + t('本文へ', 'Skip to content') + '</a>' + header + '<main id="main">' + renderMain(page, lang, formats) + '</main><footer><div class="wrap foot"><b>Powdercrawl</b>' +
    footer + '</div></footer></body></html>'
}
