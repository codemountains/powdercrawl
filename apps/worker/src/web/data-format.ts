import type { Metric, Station } from '@powdercrawl/snow-data/query'
import { link, localPath, type Cell, type Locale, type Quantity, type Reading, type StationCell } from './model'

const freshLabels: Record<Metric['freshness'], [string, string]> = {
  fresh: ['通常', 'fresh'], delayed: ['遅延', 'delayed'], stale: ['期限切れ', 'stale'],
  missing: ['欠測', 'missing'], out_of_season: ['季節休止', 'out of season'], not_observed: ['観測対象外', 'not observed'],
}

export function freshnessLabel(freshness: Metric['freshness'], lang: Locale) {
  return freshLabels[freshness][lang === 'ja' ? 0 : 1]
}

export const qualityLabels: Record<number, [string, string]> = {
  8: ['正常値', 'normal'], 5: ['準正常値・注意', 'quasi-normal, caution'], 4: ['資料不足値', 'insufficient data'],
  3: ['疑問値', 'questionable'], 2: ['利用不適値', 'unsuitable'], 1: ['資料なし', 'unreported'], 0: ['統計しない', 'not calculated'],
}
const amedasQualityLabels: Record<number, [string, string]> = {
  0: ['正常値', 'normal'], 1: ['準正常値・注意', 'quasi-normal, caution'],
  2: ['品質上の理由で非表示', 'withheld for quality'], 3: ['品質上の理由で非表示', 'withheld for quality'],
  4: ['資料不足値', 'insufficient data'], 5: ['休止中', 'suspended'], 6: ['欠測', 'missing'], 7: ['観測対象外', 'not observed'],
}

// Use JST throughout the page, independent of the Worker's default timezone.
export function timestamp(iso: string | null): Cell {
  if (!iso) return '—'
  const label = iso.length === 10 ? iso : new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ') + ' JST'
  return { kind: 'time', iso, label }
}

export function schema(variables: string[], place: Station | string, coverage?: string | null) {
  return {
    variableMeasured: variables.map(name => ({ '@type': 'PropertyValue', name, unitText: 'cm' })),
    spatialCoverage: typeof place === 'string' ? { '@type': 'Place', name: place } : {
      '@type': 'Place', name: place.name, alternateName: place.nameEn || undefined, identifier: place.id, address: place.address,
      geo: { '@type': 'GeoCoordinates', latitude: place.latitude, longitude: place.longitude, elevation: place.elevation },
    },
    ...(coverage && { temporalCoverage: coverage }),
  }
}

export function coverage(from: string | null, to: string | null) {
  if (!from || !to) return null
  return from === to ? from : from + '/' + to
}

export type MetricKind = 'snowDepth' | 'snowfall'

export function dataFormat(lang: Locale) {
  const t = (ja: string, en: string) => lang === 'ja' ? ja : en
  const tr = (labels: [string, string]) => t(...labels)
  const href = (target: string) => localPath(target, lang)
  const name = (station: Station) => lang === 'en' && station.nameEn ? station.nameEn : station.name
  const stationCell = (s: Station): StationCell => ({ kind: 'station', name: name(s), number: s.id, url: s.url })
  const status = (m: Metric) => freshnessLabel(m.freshness, lang)
  const value = (m: Metric, kind: MetricKind): Quantity | string => {
    if (m.state === 'no_phenomenon') {
      return kind === 'snowDepth' ? t('積雪なし', 'No snow on the ground') : t('現象なし', 'No snow phenomenon')
    }
    if (m.state !== 'observed') return tr(freshLabels[m.state])
    return m.value === null ? tr(freshLabels.missing) : { kind: 'quantity', value: m.value, unit: m.unit }
  }
  const isAmedas = (m: Metric) => 'qualitySystem' in m && m.qualitySystem === 'amedas_aqc'
  const quality = (m: Metric) => {
    if (m.quality === null) return '—'
    const amedas = isAmedas(m)
    const label = (amedas ? amedasQualityLabels : qualityLabels)[m.quality]
    return (amedas ? 'AQC ' : '') + m.quality + (label ? ' (' + tr(label) + ')' : '')
  }
  const metricSource = (m: Metric) => isAmedas(m)
    ? t('気象庁アメダス', 'JMA AMeDAS') : t('気象庁CSV', 'JMA CSV')
  const metric = (m: Metric, kind: MetricKind, notes: 'compact' | 'visible' = 'compact'): Reading => ({
    kind: 'reading', value: value(m, kind), freshness: m.value !== null || m.state === 'no_phenomenon' ? status(m) : undefined,
    quality: m.quality === null ? undefined : quality(m),
    source: m.sourceUrl ? link(metricSource(m), m.sourceUrl) : undefined,
    collapseNotes: notes === 'compact' && m.state === 'observed' && m.value !== null &&
      m.freshness === 'fresh' && m.quality === (isAmedas(m) ? 0 : 8),
  })
  const annotatedMetric = (m: Metric, kind: MetricKind, showFreshness: boolean): Reading => {
    const reading = metric(m, kind, 'visible')
    const notes: string[] = []
    if (m.value !== null && m.quality !== null && m.quality !== (isAmedas(m) ? 0 : 8)) {
      const meaning = (isAmedas(m) ? amedasQualityLabels : qualityLabels)[m.quality]
      notes.push(meaning ? tr(meaning) : quality(m))
    }
    if (showFreshness && (m.freshness === 'delayed' || m.freshness === 'stale')) notes.push(status(m))
    return { ...reading, notice: notes.join(' · ') }
  }
  return { t, tr, href, name, stationCell, value, status, quality, metricSource, metric, annotatedMetric }
}
