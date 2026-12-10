import { jma } from '@powdercrawl/snow-data/jma/source';
import { dailyHistoryLimitDays, type SnowData, snowfallHours } from '@powdercrawl/snow-data/query';
import { comparisonWindowHours, historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import {
  localPath,
  rankingOverviewLimit,
  rankingPath,
  snowfallRankingPath,
  stationPath,
  stationViews,
  statusPageUrl,
  viewsForStation,
} from './model';
import { agentSkillPath, guidePaths } from './pages/guide';
import { escapeHtml } from './render/html';

export const apiCatalogPath = '/.well-known/api-catalog';
const sitemapIndexPath = '/sitemap.xml';
const sitemapNamespace = 'http://www.sitemaps.org/schemas/sitemap/0.9';

// Each child sitemap lists one kind of page, so Search Console reports indexing for each kind.
// A sitemap may only list URLs under its own directory, so every child stays at the site root.
const sitemaps = new Map<string, (data: SnowData) => Promise<string[]>>([
  ['/sitemap-pages.xml', async () => [...guidePaths, '/stations', '/regions', '/rankings']],
  ['/sitemap-regions.xml', async (data) => (await data.regions()).map((r) => '/regions/' + r.id)],
  [
    '/sitemap-rankings.xml',
    async (data) => [
      ...snowfallHours.map((hours) => snowfallRankingPath(hours)),
      ...(await data.regions()).flatMap((r) =>
        r.snowCount ? snowfallHours.map((hours) => snowfallRankingPath(hours, r.id)) : [],
      ),
    ],
  ],
  ...stationViews.map(
    (view) =>
      [
        '/sitemap-stations' + view.replace('/', '-') + '.xml',
        async (data: SnowData) =>
          (await data.listStations())
            .filter((s) => viewsForStation(s.elements).includes(view))
            .map((s) => stationPath(s.id, view)),
      ] as const,
  ),
]);

export async function discovery(path: string, origin: string, data: SnowData) {
  if (path === '/robots.txt') {
    return new Response('User-agent: *\nAllow: /\n\nSitemap: ' + origin + sitemapIndexPath + '\n', {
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
      '- [Complete public page directory](' + origin + sitemapIndexPath + ')',
      '- [Terms of Use](' + origin + '/en/terms)',
      '- [Privacy Policy](' + origin + '/en/privacy)',
      '',
    ].join('\n');
    return new Response(body, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
    });
  }
  if (path === apiCatalogPath) {
    // RFC 9727 API catalog. The MCP endpoint is the only API, and it has no OpenAPI document:
    // the agent skill is the description written for machines, the MCP guide the one for people.
    const catalog = {
      linkset: [
        {
          anchor: origin + '/mcp',
          'service-desc': [{ href: origin + agentSkillPath, type: 'text/markdown' }],
          'service-doc': (['en', 'ja'] as const).map((lang) => ({
            href: origin + localPath('/docs/mcp', lang),
            type: 'text/html',
            hreflang: [lang],
          })),
          status: [{ href: statusPageUrl, type: 'text/html' }],
        },
      ],
    };
    return new Response(JSON.stringify(catalog), {
      headers: {
        'Content-Type': 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
        'Cache-Control': 'public, max-age=3600',
        // RFC 9727 requires the api-catalog relation on HEAD responses for this URI.
        Link: '<' + origin + apiCatalogPath + '>; rel="api-catalog"',
      },
    });
  }
  if (path === sitemapIndexPath) {
    const entries = [...sitemaps.keys()].map(
      (child) => '<sitemap><loc>' + escapeHtml(origin + child) + '</loc></sitemap>',
    );
    return sitemapResponse('<sitemapindex xmlns="' + sitemapNamespace + '">' + entries.join('') + '</sitemapindex>');
  }
  const pages = sitemaps.get(path);
  if (pages) {
    const entries = (await pages(data)).flatMap((target) =>
      (['ja', 'en'] as const).map(
        (lang) => '<url><loc>' + escapeHtml(origin + localPath(target, lang)) + '</loc></url>',
      ),
    );
    return sitemapResponse('<urlset xmlns="' + sitemapNamespace + '">' + entries.join('') + '</urlset>');
  }
  return null;
}

export function isSitemap(path: string) {
  return path === sitemapIndexPath || sitemaps.has(path);
}

function sitemapResponse(body: string) {
  return new Response('<?xml version="1.0" encoding="UTF-8"?>' + body, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });
}
