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
  current?: boolean
}

export function link(label: string, href: string): Link {
  return { label, href }
}

export interface Quantity {
  kind: 'quantity'
  value: number
  unit: 'cm'
}

export type Cell =
  | string
  | Link
  | Quantity
  | { kind: 'time'; iso: string; label: string }
  | { kind: 'reading'; value: string | Quantity; freshness?: string; quality?: string; source?: Link; collapseNotes?: boolean; historyNotice?: string }
  | { kind: 'parts'; parts: Cell[] }

export interface Table {
  headers: string[]
  rows: Cell[][]
  rowHeader?: number
  presentation?: 'latest' | 'hourly' | 'daily'
}

export interface Section {
  heading?: string
  headingLevel?: 2 | 3 | 4
  paragraphs?: string[]
  links?: Link[]
  controls?: Link[]
  table?: Table
}

export interface HomeContent {
  titleLines: [string, string]
  chat: {
    note: string
    scenes: Array<{
      title: string
      question: string
      answer: string
      ranking?: Array<{ station: string; cm: number }>
      recommendation?: string
    }>
  }
  faq: {
    heading: string
    groups: Array<{
      title: string
      items: Array<{ question: string; answer: string; link?: Link }>
    }>
  }
}

export interface StationSearch {
  term: string
  region?: string
}

export interface Page {
  title: string
  description: string
  sections: Section[]
  dataset?: Record<string, unknown>
  dataView?: {
    search?: StationSearch
    facts?: Array<{ label: string; value: Cell }>
    navigation?: Link[]
    schemaType?: 'Dataset' | 'CollectionPage'
  }
  home?: HomeContent
}
