import { jma } from '@powdercrawl/snow-data/jma/source'
import { renderHome } from './home'
import { renderHomeHeader } from './home-header'
import { anchor as a, escapeHtml } from './html'
import { css } from './style'
import { link, localPath, type Cell, type Link, type Locale, type Page, type Section } from './model'

function mdText(text: string) {
  return text.replace(/\\/g, '\\\\').replace(/[\[\]*_|<>]/g, '\\$&').replace(/[\r\n]+/g, ' ')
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
  const source = link(t('気象庁「最新の気象データ」', 'Latest weather data from JMA'), jma)
  const formats = [
    link(markdown ? 'HTML' : 'Markdown', markdown ? here + url.search : mdPath),
    ...(page.dataset ? [method, source] : []),
  ]
  const mdLink = ({ label, href }: Link) => {
    const target = new URL(href, url).href.replace(/[()<>]/g, c => '%' + c.charCodeAt(0).toString(16))
    return '[' + mdText(label) + '](' + target + ')'
  }
  const mdCell = (cell: Cell) => typeof cell === 'string' ? mdText(cell) : mdLink(cell)
  if (markdown) {
    const lines = ['# ' + mdText(page.title), '', mdText(page.description), '']
    for (const section of page.sections) {
      if (section.heading) lines.push('#'.repeat(section.headingLevel ?? 2) + ' ' + mdText(section.heading), '')
      for (const p of section.paragraphs ?? []) lines.push(mdText(p), '')
      if (section.table) {
        const { headers, rows } = section.table
        const row = (cells: string[]) => '| ' + cells.join(' | ') + ' |'
        lines.push(row(headers.map(mdText)), row(headers.map(() => '---')))
        rows.forEach(cells => lines.push(row(cells.map(mdCell))))
        lines.push('')
      }
      lines.push(...(section.links ?? []).map(item => '- ' + mdLink(item)), '')
    }
    lines.push(formats.map(mdLink).join(' · '), '')
    return lines.join('\n')
  }

  const links = (items: Link[]) => '<ul class="pills">' + items.map(item => '<li>' + a(item) + '</li>').join('') + '</ul>'
  const search = (section: Section) => {
    if (section.search === undefined) return ''
    const region = section.searchRegion ? '<input type="hidden" name="region" value="' + escapeHtml(section.searchRegion) + '">' : ''
    return '<form role="search" method="get" action="' + localPath('/stations', lang) + '"><label for="station-query">' +
      t('観測所名・番号・地域・所在地', 'Station name, number, region or address') + '</label><div class="fields"><input type="search" id="station-query" name="q" placeholder="' +
      t('例　白馬、長野県', 'e.g. Hakuba, Nagano') + '" value="' + escapeHtml(section.search) + '">' + region + '<button type="submit">' + t('検索', 'Search') + '</button></div></form>'
  }
  const renderSection = (section: Section) => {
    const level = section.headingLevel ?? 2
    const heading = section.heading ? `<h${level}>${escapeHtml(section.heading)}</h${level}>` : ''
    const paragraphs = (section.paragraphs ?? []).map(p => '<p>' + escapeHtml(p) + '</p>').join('')
    let table = ''
    if (section.table) {
      const { headers, rows } = section.table
      const heads = headers.map(title => '<th scope="col">' + escapeHtml(title) + '</th>').join('')
      const body = rows.map(cells => '<tr>' + cells.map(cell => '<td>' + (typeof cell === 'string' ? escapeHtml(cell) : a(cell)) + '</td>').join('') + '</tr>').join('')
      table = '<div class="scroll" tabindex="0" role="region" aria-label="' + escapeHtml(section.heading ?? page.title) +
        '"><table><thead><tr>' + heads + '</tr></thead><tbody>' + body + '</tbody></table></div>'
    }
    return '<section>' + heading + paragraphs + search(section) + table + (section.links?.length ? links(section.links) : '') + '</section>'
  }
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': page.dataset ? 'Dataset' : page.home ? 'WebSite' : 'WebPage',
    name: page.home ? 'Powdercrawl' : page.title,
    description: page.description,
    url: canonical,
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
  const main = page.home ? renderHome(page.home, page.description, lang) :
    '<div class="intro"><div class="wrap"><h1>' + escapeHtml(page.title) + '</h1><p>' + escapeHtml(page.description) + '</p></div></div><div class="wrap">' +
    page.sections.map(renderSection).join('') + '<section aria-label="' + t('形式と参照先', 'Formats and references') + '">' + links(formats) + '</section></div>'
  return '<!doctype html><html lang="' + lang + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' +
    title + '</title><meta name="description" content="' + escapeHtml(description) + '"><link rel="canonical" href="' + escapeHtml(canonical) + '">' + hreflangs +
    '<link rel="icon" type="image/png" sizes="256x256" href="/powdercrawl-icon.png">' +
    '<link rel="icon" type="image/svg+xml" sizes="any" media="(prefers-reduced-motion: no-preference)" href="/powdercrawl-icon.svg">' +
    '<link rel="alternate" type="text/markdown" href="' + escapeHtml(mdPath) + '"><style>' + css + '</style>' +
    (page.home ? '<link rel="stylesheet" href="/home.css"><link rel="stylesheet" href="/home-header.css"><link rel="stylesheet" href="/home-chat.css"><link rel="stylesheet" href="/home-faq.css"><script defer src="/home-header.js"></script><script type="module" src="/home-search.js"></script><script defer src="/home-chat.js"></script>' : '') + '<script type="application/ld+json">' +
    json + '</script></head><body><a class="skip" href="#main">' + t('本文へ', 'Skip to content') + '</a>' + header + '<main id="main">' + main + '</main><footer><div class="wrap foot"><b>Powdercrawl</b>' +
    footer + '</div></footer></body></html>'
}
