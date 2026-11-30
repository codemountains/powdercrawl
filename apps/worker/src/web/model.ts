export type Locale = 'ja' | 'en'
export const rankingPath = '/rankings/snowfall/24h'

export function localPath(path: string, lang: Locale) {
  return lang === 'ja' ? path : path === '/' ? '/en' : '/en' + path
}

export function regionRanking(id: string) {
  return '/regions/' + encodeURIComponent(id) + rankingPath
}

export interface Link {
  label: string
  href: string
}

export function link(label: string, href: string): Link {
  return { label, href }
}

export type Cell = string | Link

export interface Table {
  headers: string[]
  rows: Cell[][]
}

export interface Section {
  heading?: string
  paragraphs?: string[]
  links?: Link[]
  table?: Table
  search?: string
  searchRegion?: string
}

export interface HomeContent {
  titleLines: [string, string]
  examples: Link[]
  resources: Array<{
    icon: 'stations' | 'ranking' | 'terminal'
    heading: string
    paragraphs: string[]
    links: Link[]
  }>
}

export interface Page {
  title: string
  description: string
  sections: Section[]
  dataset?: Record<string, unknown>
  home?: HomeContent
}
