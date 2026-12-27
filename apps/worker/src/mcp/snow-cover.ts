import type { McpServer } from '@modelcontextprotocol/server';
import type { Env } from '../env';
import type { RequestRecord } from '../observability';
import { snowCoverMap } from '../viirs/map';
import { SnowCoverError, snowCover, snowCoverInput, snowCoverSchema } from '../viirs/service';
import { translator } from '../web/model';
import { escapeHtml } from '../web/render/html';
import { cacheJsonSchema } from './schema-cache';
import { language } from './schemas';

export const snowCoverTool = 'show_snow_cover';
const resourceUri = 'ui://powdercrawl/snow-cover-v1.html';
const mimeType = 'text/html;profile=mcp-app';
export const snowCoverSelection = snowCoverInput.extend({ lang: language });
const inputSchema = cacheJsonSchema(snowCoverSelection);
const outputSchema = cacheJsonSchema(snowCoverSchema);

// The host can preload or reuse this document. Only the tool result selects a date or location.
function snowCoverApp(origin: string) {
  const site = escapeHtml(origin);
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${site}; style-src 'unsafe-inline' ${site}; img-src data: blob: ${site}; connect-src ${site}; worker-src blob: data: ${site}; base-uri 'none'; form-action 'none'">
<title>Powdercrawl · VIIRS</title>
<style>
:root{color-scheme:light dark;font:1rem/1.5 system-ui,sans-serif}
body{margin:0}
footer{font-size:.8rem;padding:.5rem;overflow-wrap:anywhere}
footer a{color:light-dark(#116582,#79cce7);text-underline-offset:.2em}
footer output{user-select:all}
</style>
</head>
<body>
${snowCoverMap(origin, 'ja', true)}
<footer><a href="${site}/snow-cover" target="_blank" rel="noopener noreferrer">Powdercrawl で積雪域を確認する · Open on Powdercrawl</a> <output></output></footer>
</body></html>`;
}

export function registerSnowCover(
  server: McpServer,
  env: Env,
  origin: string,
  notice: { type: 'text'; text: string },
  record?: RequestRecord,
) {
  const meta = { ui: { domain: origin, csp: { connectDomains: [origin], resourceDomains: [origin] } } };
  server.registerResource('VIIRS snow cover map', resourceUri, { mimeType, _meta: meta }, () => ({
    contents: [{ uri: resourceUri, mimeType, _meta: meta, text: snowCoverApp(origin) }],
  }));
  server.registerTool(
    snowCoverTool,
    {
      title: 'Show satellite snow cover in Japan',
      description: [
        'Show the NASA NOAA-20 VIIRS snow cover map for Japan (VJ110A1F Version 2, nominal 375 m).',
        'Pass both latitude and longitude to check a grid cell. Omit both to start with the ski regions from Hokkaido to Nagano. Show Japan opens the nationwide view. Use date (YYYY-MM-DD, UTC) or omit for the latest product.',
        'Cite source, doi, url and product date. Report point.observedDate separately. A positive cloudPersistenceDays means a previous observation was used.',
        'Keep null values unknown. Snow cover indicates presence only. Never infer depth, snowfall or slope safety from NDSI.',
      ].join(' '),
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri } },
    },
    async ({ lang = 'ja', ...input }) => {
      const started = Date.now();
      let outcome = 'error';
      try {
        const result = await snowCover(env, origin, lang, input);
        outcome = 'ok';
        return {
          structuredContent: result,
          content: [{ type: 'text' as const, text: JSON.stringify(result) }, notice],
        };
      } catch (error) {
        const text =
          error instanceof SnowCoverError
            ? error.message
            : translator(lang)('衛星積雪域データを取得できませんでした。', 'Satellite snow cover is unavailable.');
        return { isError: true, content: [{ type: 'text' as const, text }] };
      } finally {
        if (record) record.cache = 'bypass';
        try {
          env.MCP_USAGE.writeDataPoint({
            indexes: [snowCoverTool],
            blobs: [outcome, 'bypass'],
            doubles: [Date.now() - started],
          });
        } catch {}
      }
    },
  );
}
