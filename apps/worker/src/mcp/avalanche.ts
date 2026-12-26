import type { McpServer } from '@modelcontextprotocol/server';
import { maxRegionLength } from '@powdercrawl/snow-data/query/filters';
import * as z from 'zod';
import { cardHtml } from '../avalanche/card';
import { janTimePattern } from '../avalanche/provider';
import { avalancheCardId, avalanchePath, type SearchResult, search } from '../avalanche/service';
import type { Env } from '../env';
import { type Locale, localPath, translator } from '../web/model';
import { avalancheApp, refreshAvalancheTool } from './avalanche-app';
import { protocolVersions } from './info';
import { cacheJsonSchema } from './schema-cache';
import { language, placeId, placeQuery, snowPlace } from './schemas';

export { refreshAvalancheTool };
export const avalancheTool = 'show_avalanche_danger';
const resourceUri = 'ui://powdercrawl/avalanche-v2.html';
const mimeType = 'text/html;profile=mcp-app';
const resourceMeta = { ui: { csp: { connectDomains: [], resourceDomains: [] } } };

const selectionSchema = z.strictObject({
  region: z.string().trim().min(1).max(maxRegionLength).optional().describe('JAN bulletin region name or code.'),
  query: placeQuery.optional(),
  place_id: placeId.optional(),
  point: z.enum(['upper', 'base']).optional().describe('Ski resorts only. Defaults to upper.'),
  offset: z.int().min(0).optional().describe('Skip this many location candidates for a name search.'),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  lang: language,
});
const inputSchema = cacheJsonSchema(selectionSchema);
const refreshSchema = cacheJsonSchema(selectionSchema.extend({ view_request_id: z.uuid().optional() }));
const uiEnvelope = z.object({
  'io.modelcontextprotocol/protocolVersion': z.literal(protocolVersions[0]),
  'io.modelcontextprotocol/clientCapabilities': z.object({
    extensions: z.object({
      'io.modelcontextprotocol/ui': z.object({
        mimeTypes: z.array(z.string()).refine((types) => types.includes(mimeType)),
      }),
    }),
  }),
});

const region = z.object({ code: z.string(), name: z.string(), url: z.url() });
const navigationSchema = z.object({
  status: z.enum(['regions', 'candidates', 'not_found', 'outside', 'ambiguous', 'unavailable', 'no_bulletin', 'ok']),
  url: z.url().describe('Open this Powdercrawl page to check current information.'),
  region: region.optional(),
  regions: z.array(region),
  candidates: z.array(snowPlace.omit({ latitude: true, longitude: true, elevation: true })),
  nextUrl: z.url().optional(),
  guidance: z.string(),
});
const refreshOutput = cacheJsonSchema(navigationSchema);
const janTime = z.string().regex(janTimePattern);
const searchOutput = cacheJsonSchema(
  navigationSchema.extend({
    announcedAt: janTime.optional().describe('JAN issue time in JST for a current bulletin without MCP Apps.'),
    expiresAt: janTime.optional().describe('JAN expiry time in JST for a current bulletin without MCP Apps.'),
  }),
);

// Only a search without an app can include bulletin times. Never copy ratings into a transcript.
function navigation(result: SearchResult, lang: Locale, mode: 'app' | 'chat' | 'link') {
  const t = translator(lang);
  const { status, url, region, regions, nextUrl } = result;
  const chat = mode === 'chat';
  const bulletin = chat && status === 'ok' ? result.bulletin : undefined;
  const guidance = {
    regions: t('発表区域を選んでください。', 'Select a bulletin region.'),
    candidates: chat
      ? t(
          '候補の地点名と所在地を示し、選択を求めてください。',
          'List the candidate names and locations and ask the user to choose.',
        )
      : t('候補から地点を選んでください。', 'Choose a location from the candidates.'),
    ambiguous:
      result.coordinates || result.place
        ? t(
            '境界上または複数の区域に当たります。発表区域を確認してください。',
            'This point is on a boundary or in overlapping regions. Check the listed regions.',
          )
        : t('該当する発表区域を選んでください。', 'Choose the matching bulletin region.'),
    not_found: t('区域名や地点名を確認してください。', 'Check the region or place name.'),
    outside: t('この地点は発表区域外です。', 'This point is outside the bulletin regions.'),
    unavailable: chat
      ? t(
          '雪崩情報を取得できませんでした。JAN の発表一覧をご確認ください。 https://data.nadare.jp/avalanche_informations/',
          'Could not retrieve avalanche information. Check the JAN bulletin list at https://data.nadare.jp/avalanche_informations/?locale=en',
        )
      : t('雪崩情報を取得できませんでした。', 'Avalanche information is unavailable.'),
    no_bulletin: t('現在、有効な発表はありません。', 'No current bulletin.'),
    ok: {
      app: t(
        'アプリかリンク先で最新の雪崩情報と詳細を確認してください。',
        'Check the app or open the link for the current avalanche bulletin and its details.',
      ),
      chat: t(
        'JAN の発表区域、発表日時、有効期限（JST）とリンクを示してください。リンク先で山岳域の3標高帯（アルパイン・森林限界・森林帯）の最新の雪崩危険度を確認できます。',
        'Show the JAN region, issue and expiry times in JST and the link. The link shows current backcountry ratings for Alpine, Treeline and Below Treeline.',
      ),
      link: t(
        'リンク先で最新の雪崩情報と詳細を確認してください。',
        'Open the link for the current avalanche bulletin and its details.',
      ),
    }[mode],
  }[status];
  return {
    status,
    url: bulletin ? url + '#' + avalancheCardId : url,
    ...(bulletin && { announcedAt: bulletin.announced_at, expiresAt: bulletin.expires_at }),
    region,
    regions,
    nextUrl,
    candidates: result.candidates.map(({ id, kind, name, location, point, estimated, url }) => ({
      id,
      kind,
      name,
      location,
      point,
      estimated,
      url,
    })),
    guidance: guidance + t(' 滑走の安全性を示すものではありません。', ' This does not establish that a slope is safe.'),
  };
}

export function registerAvalanche(server: McpServer, env: Env, origin: string, notice: { type: 'text'; text: string }) {
  server.registerResource('JAN avalanche bulletin', resourceUri, { mimeType, _meta: resourceMeta }, () => ({
    contents: [{ uri: resourceUri, mimeType, _meta: resourceMeta, text: avalancheApp(origin) }],
  }));

  for (const name of [avalancheTool, refreshAvalancheTool]) {
    const refresh = name === refreshAvalancheTool;
    server.registerTool(
      name,
      {
        title: refresh ? 'Refresh the avalanche bulletin view' : 'Find a JAN avalanche bulletin',
        description: refresh
          ? 'Refresh the current Powdercrawl avalanche app view.'
          : [
              'Find Japan Avalanche Network (JAN) backcountry information. Choose one of region, query (mountain or ski resort), place_id, or both latitude and longitude. Omit all to list regions.',
              'List candidate names and locations or link each matching region. Ask the user to choose and use the selected place_id or region code.',
              'For a current bulletin, share url as a link labeled with the region. Include announcedAt and expiresAt in JST when provided. Call again for current information.',
              'Follow guidance for other statuses. Do not reproduce, infer or summarize danger ratings or assess slope safety. Regional bulletins do not rate ski resort terrain.',
            ].join(' '),
        inputSchema: refresh ? refreshSchema : inputSchema,
        outputSchema: refresh ? refreshOutput : searchOutput,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: { ui: refresh ? { visibility: ['app'] } : { resourceUri } },
      },
      async ({ lang = 'ja', ...selection }, { mcpReq }) => {
        // A UUID correlates the response with a view. Legacy metadata cannot establish UI support.
        const viewId = refresh && 'view_request_id' in selection && selection.view_request_id;
        const supportsView = uiEnvelope.safeParse(mcpReq.envelope).success;
        const showView = supportsView && typeof viewId === 'string';
        const start = Date.now();
        let outcome = 'error';
        try {
          const result = await search(env, origin, lang, selection);
          const hasView = refresh ? showView : supportsView;
          const mode = hasView ? 'app' : refresh ? 'link' : 'chat';
          const visible = navigation(result, lang, mode);
          outcome = result.status === 'unavailable' ? 'error' : 'ok';
          // The host may replay the initial result from history. Only a fresh app call gets the view.
          return {
            structuredContent: visible,
            content: [{ type: 'text' as const, text: JSON.stringify(visible) }, notice],
            ...(showView && {
              _meta: {
                viewRequestId: viewId,
                html: cardHtml(result, lang),
                expiresAt: result.bulletin?.expires_at ?? null,
                serverTime: Date.now(),
              },
            }),
          };
        } catch (error) {
          const t = translator(lang);
          const text =
            error instanceof RangeError
              ? t(
                  '発表区域、地点名、地点ID、緯度と経度の組のいずれかを指定してください。',
                  'Choose a region, a location name, a place ID or a latitude and longitude pair.',
                )
              : t('雪崩情報を取得できませんでした。', 'Avalanche information is unavailable.');
          return {
            isError: true,
            content: [{ type: 'text' as const, text: text + ' ' + origin + localPath(avalanchePath, lang) }],
          };
        } finally {
          try {
            env.MCP_USAGE.writeDataPoint({
              indexes: [name],
              blobs: [outcome, 'bypass'],
              doubles: [Date.now() - start],
            });
          } catch {}
        }
      },
    );
  }
}
