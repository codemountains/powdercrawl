import { snowfallHours } from '@powdercrawl/snow-data/query'

export type Locale = 'ja' | 'en'
export function snowfallRankingPath(hours: number, region?: string) {
  return (region ? '/regions/' + encodeURIComponent(region) : '') + '/rankings/snowfall/' + hours + 'h'
}

export const rankingPath = snowfallRankingPath(24)

export function matchSnowfallRanking(path: string) {
  const match = /^(?:\/regions\/([a-z][a-z0-9-]*))?\/rankings\/snowfall\/([1-9]\d?)h$/.exec(path)
  if (!match) return null
  const hours = snowfallHours.find(period => period === Number(match[2]))
  return hours ? { region: match[1], hours } : null
}

export function showsObservationAge(path: string) {
  return path === '/rankings' || !!matchSnowfallRanking(path) || /^\/regions\/[a-z][a-z0-9-]*$/.test(path)
    || /^\/stations\/\d{5}(?:\/(?:hourly|statistics))?$/.test(path)
    || path === '/stations/compare' || path === '/observations/search'
}

export const rankingOverviewLimit = 10

export function localPath(path: string, lang: Locale) {
  return lang === 'ja' ? path : path === '/' ? '/en' : '/en' + path
}

export function canonicalPageUrl(path: string, url: URL, lang: Locale) {
  const queryDefinesView = path === '/stations/nearby' || path === '/stations/compare'
    || path === '/observations/search' || /^\/stations\/\d{5}\/statistics$/.test(path)
  return url.origin + localPath(path, lang) + (queryDefinesView ? url.search : '')
}

export function regionRanking(id: string) {
  return snowfallRankingPath(24, id)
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
  quality?: string
  source?: Link
  collapseNotes?: boolean
  notice?: string
}

export interface TimeCell {
  kind: 'time'
  iso: string
  label: string
  ageMinutes?: number
}

export type Cell =
  | string
  | Link
  | Quantity
  | Reading
  | StationCell
  | TimeCell
  | { kind: 'parts'; parts: Cell[] }

export type Table = {
  headers: string[]
  rowHeader?: number
} & (
  | { presentation?: 'latest' | 'hourly' | 'daily'; rows: Cell[][] }
  | { presentation: 'ranking'; periodHours: number; rows: Array<[rank: string, station: StationCell, snowfall: Reading, prefecture: Link, published: Cell]> }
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
  agentPrompt: string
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

export interface Page {
  title: string
  description: string
  sections: Section[]
  dataset?: Record<string, unknown>
  dataView?: {
    facts?: Array<{ label: string; value: Cell }>
    navigation?: Link[]
    schemaType?: 'Dataset' | 'CollectionPage'
  }
  home?: HomeContent
}
