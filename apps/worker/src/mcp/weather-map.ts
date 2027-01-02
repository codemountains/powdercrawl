import type { McpServer } from '@modelcontextprotocol/server';
import type { Env } from '../env';
import type { RequestRecord } from '../observability';
import { weatherMap } from '../weather-map/map';
import {
  reliefOrigin,
  selectWeatherMap,
  WeatherMapError,
  weatherMapInput,
  weatherMapSchema,
} from '../weather-map/service';
import { translator, weatherMapPath } from '../web/model';
import { escapeHtml } from '../web/render/html';
import { cacheJsonSchema } from './schema-cache';
import { language } from './schemas';

export const weatherMapTool = 'show_weather_map';
const resourceUri = 'ui://powdercrawl/weather-map-v1.html';
const mimeType = 'text/html;profile=mcp-app';
const inputSchema = cacheJsonSchema(weatherMapInput.extend({ lang: language }));
const outputSchema = cacheJsonSchema(weatherMapSchema);

function weatherMapApp(origin: string) {
  const site = escapeHtml(origin);
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${site}; style-src 'unsafe-inline' ${site}; img-src data: blob: ${site} ${reliefOrigin}; connect-src ${site} ${reliefOrigin}; worker-src blob: data: ${site}; base-uri 'none'; form-action 'none'">
<title>Powdercrawl · Weather map</title>
<style>
:root{color-scheme:light dark;font:1rem/1.5 system-ui,sans-serif}
body{margin:0}
footer{font-size:.8rem;padding:.5rem;overflow-wrap:anywhere}
footer a{color:light-dark(#116582,#79cce7);text-underline-offset:.2em}
footer output{user-select:all}
</style>
</head>
<body>
${weatherMap(origin, 'ja', true)}
<footer><a href="${site}${weatherMapPath}" target="_blank" rel="noopener noreferrer">降雪・風の地図を開く · Open on Powdercrawl</a> <output></output></footer>
</body></html>`;
}

export function registerWeatherMap(
  server: McpServer,
  env: Env,
  origin: string,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  notice: { type: 'text'; text: string },
  record?: RequestRecord,
) {
  const domains = [origin, reliefOrigin];
  const meta = { ui: { domain: origin, csp: { connectDomains: domains, resourceDomains: domains } } };
  server.registerResource('Snowfall and wind map', resourceUri, { mimeType, _meta: meta }, () => ({
    contents: [{ uri: resourceUri, mimeType, _meta: meta, text: weatherMapApp(origin) }],
  }));
  server.registerTool(
    weatherMapTool,
    {
      title: 'Show an animated snowfall and wind map of Japan',
      description: [
        'Show JMA 3-hour snowfall analyses (cm) and model forecasts of snowfall water equivalent or precipitation (mm).',
        'Select ICON, IFS, GFS or MSM. Supply both latitude and longitude to center the map. Past wind and temperatures use MSM initial states.',
        'Cite url, source and valid time. Keep analyses separate from observations and from forecasts. Compare the same model intervals and report run and retrieval times separately.',
        'This tool returns map availability, not point readings. Use get_weather_forecast for numbers. Missing layers are unknown. Never infer snowfall from total precipitation.',
      ].join(' '),
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      _meta: { ui: { resourceUri } },
    },
    async ({ lang = 'ja', ...input }) => {
      const started = Date.now();
      let outcome = 'error';
      try {
        const result = await selectWeatherMap(env, origin, lang, input, (task) => ctx.waitUntil(task));
        outcome = result.warnings.length ? 'partial' : 'ok';
        return {
          structuredContent: result,
          content: [{ type: 'text' as const, text: JSON.stringify(result) }, notice],
        };
      } catch (error) {
        const text =
          error instanceof WeatherMapError
            ? error.message
            : translator(lang)('気象マップのデータを取得できません。', 'Weather map data is unavailable.');
        return { isError: true, content: [{ type: 'text' as const, text }] };
      } finally {
        if (record) record.cache = 'bypass';
        try {
          env.MCP_USAGE.writeDataPoint({
            indexes: [weatherMapTool],
            blobs: [outcome, 'bypass'],
            doubles: [Date.now() - started],
          });
        } catch {}
      }
    },
  );
}
