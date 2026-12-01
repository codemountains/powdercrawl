import { jma } from '@powdercrawl/snow-data/jma/source'
import type { SnowData } from '@powdercrawl/snow-data/query'
import { guidePaths } from './guide'
import { localPath, rankingOverviewLimit, rankingPath, regionRanking } from './model'
import { escapeHtml } from './html'

export async function discovery(path: string, origin: string, data: SnowData) {
  if (path === '/robots.txt') {
    return new Response('User-agent: *\nAllow: /\n\nSitemap: ' + origin + '/sitemap.xml\n', {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
    })
  }
  if (path === '/llms.txt') {
    const body = [
      '# Powdercrawl', '',
      '> Find your next powder snow. Hourly snow depth and official 1-hour and 24-hour snowfall at JMA stations across Japan.',
      '', '## Data', '',
      '- [Stations](' + origin + '/en/stations.md) — find a station by number, name or region. Station pages show the latest season snowfall total and link to hourly and daily history.',
      '- [Regions](' + origin + '/en/regions.md) — browse local observations and follow the link to the regional ranking.',
      '- [National 24-hour snowfall ranking](' + origin + '/en' + rankingPath + '.md)',
      '- [Regional ranking directory](' + origin + '/en/rankings.md) — the top ' + rankingOverviewLimit + ' stations nationwide and links to rankings for each area.',
      '- [日本語の観測所一覧](' + origin + '/stations.md)',
      '', '## Access and interpretation', '',
      'Append .md to a data page URL or request Accept: text/markdown. Times and dates use JST. Hourly history covers 14 days and daily maxima cover 30 completed days. Cite the station, reference time, unit and source. Missing data is unknown and rankings exclude stale readings. Station observations describe conditions at the sensor site.',
      '', '- [Official JMA source](' + jma + ') — normalized and ranked by Powdercrawl.',
      '- [Definitions and quality](' + origin + '/en/methodology)',
      '- [MCP connection instructions](' + origin + '/en/docs/mcp) — read-only Streamable HTTP at ' + origin + '/mcp',
      '- [Complete public page directory](' + origin + '/sitemap.xml)',
      '- [Terms of use](' + origin + '/en/terms)', '',
    ].join('\n')
    return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } })
  }
  if (path === '/sitemap.xml') {
    const [ids, regions] = await Promise.all([data.stationIds(), data.regions()])
    const paths = [
      ...guidePaths, '/stations', '/regions', '/rankings', rankingPath,
      ...ids.flatMap(id => ['/stations/' + id, '/stations/' + id + '/hourly', '/stations/' + id + '/daily']),
      ...regions.flatMap(r => ['/regions/' + r.id, regionRanking(r.id)]),
    ]
    const entries = paths.flatMap(target => (['ja', 'en'] as const).map(lang =>
      '<url><loc>' + escapeHtml(origin + localPath(target, lang)) + '</loc></url>',
    ))
    return new Response('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + entries.join('') + '</urlset>', {
      headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-cache, must-revalidate' },
    })
  }
  return null
}
