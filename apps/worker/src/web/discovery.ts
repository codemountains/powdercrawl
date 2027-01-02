import { sha256Hex } from '@powdercrawl/snow-data/digest';
import { jma } from '@powdercrawl/snow-data/jma/source';
import {
  dailyHistoryLimitDays,
  nearbySnowPath,
  overnightStartHourJst,
  placeDirectory,
  type SnowData,
  snowfallHours,
} from '@powdercrawl/snow-data/query';
import { comparisonWindowHours, historyLimitHours } from '@powdercrawl/snow-data/query/hourly-time';
import { upperAirStations } from '@powdercrawl/snow-data/stations/upper-air';
import { capabilities, protocolVersions, serverInfo } from '../mcp/info';
import { conditional } from './http';
import {
  localPath,
  rankingOverviewLimit,
  rankingPath,
  snowCoverPath,
  snowfallRankingPath,
  snowfallTotalsPath,
  stationPath,
  stationViews,
  statusPageUrl,
  viewsForStation,
} from './model';
import { agentSkillPath, guidePaths } from './pages/guide';
import { escapeHtml } from './render/html';

export const apiCatalogPath = '/.well-known/api-catalog';
// ARD names /.well-known/ard.json as its path. Older ARD drafts, SEP-2127 clients and agent readiness
// checkers read the AI Catalog path.
export const ardPaths = ['/.well-known/ard.json', '/.well-known/ai-catalog.json'];
const aiCatalogType = 'application/ai-catalog+json';
// SEP-2127 reserves <streamable-http-url>/server-card. Agent readiness checkers still read the
// well-known path from the SEP-1649 draft.
export const serverCardPaths = ['/mcp/server-card', '/.well-known/mcp/server-card.json'];
const serverCardType = 'application/mcp-server-card+json';
const sitemapIndexPath = '/sitemap.xml';
const sitemapNamespace = 'http://www.sitemaps.org/schemas/sitemap/0.9';

// A sitemap may only list URLs under its own directory, so every child stays at the site root.
const sitemaps = new Map<string, (data: SnowData) => Promise<string[]>>([
  ['/sitemap-pages.xml', async () => [...guidePaths, '/stations', '/regions', '/rankings', snowCoverPath]],
  [
    '/sitemap-upper-air.xml',
    async () => ['/upper-air', ...upperAirStations.map((station) => '/upper-air/' + station.wmoId)],
  ],
  [
    '/sitemap-places.xml',
    async () => [
      '/ski-resorts',
      '/mountains',
      ...placeDirectory('mountain').prefectures.map(({ id }) => '/mountains/' + id),
    ],
  ],
  ['/sitemap-regions.xml', async (data) => (await data.regions()).map((r) => '/regions/' + r.id)],
  [
    '/sitemap-rankings.xml',
    async (data) => [
      ...snowfallHours.map((hours) => snowfallRankingPath(hours)),
      snowfallTotalsPath,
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
          (await data.listStations()).stations
            .filter((s) => viewsForStation(s.elements).includes(view))
            .map((s) => stationPath(s.id, view)),
      ] as const,
  ),
]);

export async function discovery(
  path: string,
  origin: string,
  data: SnowData,
  avalancheWeb = false,
  avalancheApp = false,
  forecastEnabled = false,
) {
  if (path === '/robots.txt') {
    return new Response(
      'User-agent: SemrushBot\nUser-agent: DataForSeoBot\nUser-agent: MJ12bot\nUser-agent: SERankingBacklinksBot\nDisallow: /\n\nUser-agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=yes\nAllow: /\n' +
        'Disallow: /forecast\nDisallow: /ja/forecast\nDisallow: /en/forecast\n' +
        (avalancheWeb ? 'Disallow: /avalanche\nDisallow: /ja/avalanche\nDisallow: /en/avalanche\n' : '') +
        '\nSitemap: ' +
        origin +
        sitemapIndexPath +
        '\n',
      {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
      },
    );
  }
  if (path === '/llms.txt') {
    const body = [
      '# Powdercrawl',
      '',
      '> Find your next powder day. Check snow, surface weather and upper-air observations across Japan and compare hourly forecasts and daily snowfall totals from Open-Meteo.',
      '',
      '## Data',
      '',
      ...(forecastEnabled
        ? [
            `- [Weather map](${origin}/en/methodology#weather-map) — call show_weather_map to play JMA 3-hour snowfall analyses in cm and model forecasts of snowfall water equivalent or precipitation in mm, 10 m wind and temperatures at 850 or 700 hPa. Cite the analysis time or forecast model, run and valid time separately. Missing layers are unknown.`,
          ]
        : []),
      `- [Satellite snow cover](${origin}/en/snow-cover.md) — call show_snow_cover or GET /api/snow-cover with optional latitude and longitude together and date (YYYY-MM-DD, UTC). Cite NASA NSIDC DAAC VJ110A1F V2, the product date and pixel observation date. Snow cover does not measure depth or snowfall. Null means unknown.`,
      ...(avalancheWeb
        ? [
            `- [Backcountry avalanche information](${origin}/en/avalanche) — ${avalancheApp ? 'Call show_avalanche_danger for each request. Share the link and any returned issue and expiry times in JST. ' : ''}Direct readers to the current display. Do not copy ratings, summarize JAN bulletins or assess slope safety.`,
          ]
        : []),
      '- [Snow near a mountain or ski resort](' +
        origin +
        '/en' +
        nearbySnowPath +
        '.md?q=' +
        encodeURIComponent('白馬岳') +
        ') — call get_nearby_snow with a name or place_id. Choose from the returned candidates when needed. Cite the JMA station, distance, elevation and time. The readings describe the station site.',
      '- [Ski resorts](' +
        origin +
        '/en/ski-resorts.md) and [mountains by prefecture](' +
        origin +
        '/en/mountains.md) — browse names, elevations and locations. The place_id in each row also works with get_nearby_snow, get_weather_forecast and compare_places.',
      '- For webcam links, open a ski resort page or call get_live_cameras with a resort name or place_id. The tool also provides instructions for reading snow gauges. Cite the listing page and check the capture time before interpreting a frame.',
      '- [Stations](' +
        origin +
        '/en/stations.md) — find a station by number, name or region. Search with q, for example [Hakuba](' +
        origin +
        '/en/stations.md?q=Hakuba). The station_id in each row also works with get_latest_observations, get_observation_history and get_statistics. Station pages show observations for the instruments at each site, including hourly air temperature, wind speed and direction, relative humidity, sunshine duration, weather and visibility where observed, reporting-day temperature and wind extremes, rolling precipitation in mm and snowfall in cm. Add from_jst and to_jst (YYYY-MM-DDTHH:00 JST) to an hourly page for a fixed period that excludes the start hour and includes the end hour.',
      '- [Regions](' +
        origin +
        '/en/regions.md) — browse local observations and follow the link to the regional ranking.',
      '- [Upper-air observations](' +
        origin +
        '/en/upper-air.md) — compare JMA radiosonde temperatures, dew points and Powdercrawl-calculated relative humidity at 850, 700 and 500 hPa for one sounding time. Follow a WMO station link for launch times, height and wind. Distributed via WIS 2.0 Core.',
      '- [Hourly forecasts and daily snowfall by model](' +
        origin +
        '/en/methodology#forecast) — call get_weather_forecast or request /en/forecast.md with a mountain or resort place_id (point=upper or base for resorts), or with latitude, longitude and optional elevation in metres. For 2–5 points use compare_places to compare nearby station snow and forecasts. Coordinates and any selected elevation go to Open-Meteo. Cite [Open-Meteo](https://open-meteo.com/) and [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), the model, forecast date or hour in JST, unit, retrieval time and forecast page. Keep each model separate from observations. A missing value is unknown.',
      '- [National 24-hour snowfall ranking](' + origin + '/en' + rankingPath + '.md)',
      '- [Time-window snowfall ranking](' +
        origin +
        '/en' +
        snowfallTotalsPath +
        '.md) — 1-hour snowfall added up from ' +
        overnightStartHourJst +
        ':00 JST through the latest published hour and ranked across Japan. Add from_jst and to_jst (YYYY-MM-DDTHH:00 JST), region or station_ids for other hours and places.',
      '- [Regional ranking directory](' +
        origin +
        '/en/rankings.md) — the top ' +
        rankingOverviewLimit +
        ' stations nationwide by 24-hour and by time-window snowfall, and links to rankings for each area.',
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
        ' hours. Surface readings describe conditions at the sensor site. For upper-air data, cite JMA via WIS 2.0 Core, the launch site, sounding time and pressure level.',
      '',
      '- [JMA surface data](' + jma + ') — normalized and ranked by Powdercrawl.',
      '- [Definitions and quality](' + origin + '/en/methodology)',
      '- [MCP connection instructions](' + origin + '/en/docs/mcp) — read-only Streamable HTTP at ' + origin + '/mcp',
      '- [Instructions for AI agents](' +
        origin +
        agentSkillPath +
        ') — connect to Powdercrawl and cite observations and forecasts.',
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
          'service-meta': [{ href: origin + serverCardPaths[0], type: serverCardType }],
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

export function ardManifest(request: Request) {
  const { origin } = new URL(request.url);
  const catalog = {
    specVersion: '0.9',
    host: {
      displayName: 'Powdercrawl',
      identifier: 'powdercrawl.com',
      documentationUrl: origin + localPath('/docs/mcp', 'en'),
    },
    entries: [
      {
        identifier: 'urn:air:powdercrawl.com:powdercrawl:mcp',
        displayName: serverInfo.name,
        type: serverCardType,
        url: origin + serverCardPaths[0],
        representativeQueries: [
          'Where in Japan has the most new snow in the last 24 hours?',
          'What is the current snow depth at Hakuba?',
          'How do hourly snowfall forecasts compare tomorrow near 36.7° N, 137.83° E at 1,800 m?',
          'Compare snowfall at Kutchan and Hakuba',
          'Find snow observation stations near Myoko Kogen',
        ],
      },
    ],
  };
  const type = request.headers.get('Accept')?.toLowerCase().includes(aiCatalogType)
    ? aiCatalogType
    : 'application/json';
  return new Response(JSON.stringify(catalog), {
    headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600', Vary: 'Accept' },
  });
}

// MCP Server Card. The top-level fields follow the SEP-2127 v1 schema, which allows other
// members. serverInfo, transport and capabilities follow the SEP-1649 draft that checkers read.
export async function serverCard(request: Request, avalancheApp = false) {
  const { origin } = new URL(request.url);
  const endpoint = origin + '/mcp';
  const card = {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    name: 'com.powdercrawl/powdercrawl',
    version: serverInfo.version,
    title: serverInfo.name,
    description: avalancheApp
      ? 'Japan snow and weather observations, satellite snow cover, forecasts and JAN avalanche bulletins.'
      : 'Explore satellite snow cover, snowfall, upper-air observations and weather forecasts in Japan.',
    websiteUrl: origin + localPath('/docs/mcp', 'en'),
    repository: { url: 'https://github.com/codemountains/powdercrawl', source: 'github' },
    icons: [{ src: origin + '/powdercrawl-icon.png', mimeType: 'image/png', sizes: ['256x256'] }],
    remotes: [{ type: 'streamable-http', url: endpoint, supportedProtocolVersions: protocolVersions }],
    serverInfo,
    transport: { type: 'streamable-http', endpoint },
    capabilities,
  };
  const body = JSON.stringify(card);
  const type = request.headers.get('Accept')?.toLowerCase().includes(serverCardType)
    ? serverCardType
    : 'application/json';
  const headers = new Headers({ 'Content-Type': type, 'Cache-Control': 'public, max-age=3600', Vary: 'Accept' });
  headers.set('ETag', '"' + (await sha256Hex(new TextEncoder().encode(type + '\n' + body))) + '"');
  return conditional(new Response(body, { headers }), request);
}

export function isSitemap(path: string) {
  return path === sitemapIndexPath || sitemaps.has(path);
}

function sitemapResponse(body: string) {
  return new Response('<?xml version="1.0" encoding="UTF-8"?>' + body, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });
}
