export type Locale = 'ja' | 'en'
export const rankingPath = '/rankings/snowfall/24h'
export const rankingOverviewLimit = 10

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

export interface StationCell {
  kind: 'station'
  name: string
  number: string
  url: string
}

export function stationLink(station: StationCell): Link {
  return link(station.name + ' (' + station.number + ')', station.url)
}

export interface Quantity {
  kind: 'quantity'
  value: number
  unit: 'cm'
}

export interface Reading {
  kind: 'reading'
  value: string | Quantity
  freshness?: string
  quality?: string
  source?: Link
  collapseNotes?: boolean
  notice?: string
}

export type Cell =
  | string
  | Link
  | Quantity
  | Reading
  | StationCell
  | { kind: 'time'; iso: string; label: string }
  | { kind: 'parts'; parts: Cell[] }

export type Table = {
  headers: string[]
  rowHeader?: number
} & (
  | { presentation?: 'latest' | 'hourly' | 'daily'; rows: Cell[][] }
  | { presentation: 'ranking'; rows: Array<[rank: string, station: StationCell, snowfall: Reading, prefecture: Link, published: Cell]> }
)

export interface Section {
  id?: string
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
