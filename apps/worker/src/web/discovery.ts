import { jma } from '@powdercrawl/snow-data/jma/source';
import { dailyHistoryLimitDays, type SnowData, snowfallHours } from '@powdercrawl/snow-data/query';
import { comparisonWindowHours, historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import {
  localPath,
  rankingOverviewLimit,
  rankingPath,
  snowfallRankingPath,
  stationPath,
  viewsForStation,
} from './model';
import { agentSkillPath, guidePaths } from './pages/guide';
import { escapeHtml } from './render/html';

export async function discovery(path: string, origin: string, data: SnowData) {
  if (path === '/robots.txt') {
    return new Response('User-agent: *\nAllow: /\n\nSitemap: ' + origin + '/sitemap.xml\n', {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
    });
  }
  if (path === '/llms.txt') {
    const body = [
      '# Powdercrawl',
      '',
      '> Find your next powder day. Snow depth, snowfall, precipitation, temperature and wind at JMA stations across Japan.',
      '',
      '## Data',
      '',
      '- [Stations](' +
        origin +
        '/en/stations.md) — find a station by number, name or region. Station pages show observations for the instruments at each site, including hourly air temperature, wind speed and direction, relative humidity, sunshine duration, weather and visibility where observed, reporting-day temperature and wind extremes, rolling precipitation in mm and snowfall in cm.',
      '- [Regions](' +
        origin +
        '/en/regions.md) — browse local observations and follow the link to the regional ranking.',
      '- [National 24-hour snowfall ranking](' + origin + '/en' + rankingPath + '.md)',
      '- [Regional ranking directory](' +
        origin +
        '/en/rankings.md) — the top ' +
        rankingOverviewLimit +
        ' stations nationwide and links to rankings for each area.',
      '- [Station directory in Japanese](' + origin + '/stations.md)',
      '',
      '## Access and interpretation',
      '',
      'Append .md to a data page URL or request Accept: text/markdown. Times and dates use JST. Hourly history covers ' +
        historyLimitHours / 24 +
        ' days and daily maxima cover ' +
        dailyHistoryLimitDays +
        ' completed days. Cite the station, observation time or reporting date, unit and source. Missing data is unknown. Rankings only include readings observed within the past ' +
        comparisonWindowHours +
        ' hours. Station observations describe conditions at the sensor site.',
      '',
      '- [JMA source](' + jma + ') — normalized and ranked by Powdercrawl.',
      '- [Definitions and quality](' + origin + '/en/methodology)',
      '- [MCP connection instructions](' + origin + '/en/docs/mcp) — read-only Streamable HTTP at ' + origin + '/mcp',
      '- [Instructions for AI agents](' +
        origin +
        agentSkillPath +
        ') — connect to Powdercrawl and cite snow observations.',
      '- [Complete public page directory](' + origin + '/sitemap.xml)',
      '- [Terms of Use](' + origin + '/en/terms)',
      '- [Privacy Policy](' + origin + '/en/privacy)',
      '',
    ].join('\n');
    return new Response(body, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
    });
  }
  if (path === '/sitemap.xml') {
    const [stations, regions] = await Promise.all([data.listStations(), data.regions()]);
    const paths = [
      ...guidePaths,
      '/stations',
      '/regions',
      '/rankings',
      ...snowfallHours.map((hours) => snowfallRankingPath(hours)),
      ...stations.flatMap((s) => viewsForStation(s.elements).map((view) => stationPath(s.id, view))),
      ...regions.flatMap((r) => [
        '/regions/' + r.id,
        ...(r.snowCount ? snowfallHours.map((hours) => snowfallRankingPath(hours, r.id)) : []),
      ]),
    ];
    const entries = paths.flatMap((target) =>
      (['ja', 'en'] as const).map(
        (lang) => '<url><loc>' + escapeHtml(origin + localPath(target, lang)) + '</loc></url>',
      ),
    );
    return new Response(
      '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        entries.join('') +
        '</urlset>',
      {
        headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
      },
    );
  }
  return null;
}
