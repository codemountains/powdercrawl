import { McpServer } from '@modelcontextprotocol/server';
import { SnowData } from '@powdercrawl/snow-data/query';
import { appEnabled } from '../avalanche/service';
import type { Env } from '../env';
import { type CacheStatus, logError, type RequestRecord, type TracingContext } from '../observability';
import { cacheKey, edgeCacheControl } from '../web/cache';
import { avalancheTool, refreshAvalancheTool, registerAvalanche } from './avalanche';
import { comparePlacesTool, registerComparePlaces } from './compare-places';
import { forecastTool, registerForecast } from './forecast';
import { serverInfo } from './info';
import { liveCamerasTool, registerLiveCameras } from './live-cameras';
import { cacheJsonSchema } from './schema-cache';
import { registerSnowCover, snowCoverTool } from './snow-cover';
import { type RegisterTool, registerTools, type ToolConfig, toolUpdate } from './tools';
import { registerWeatherMap, weatherMapTool } from './weather-map';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function updates(names: ReadonlySet<string>) {
  // Limit the model's notice to registered tools. The app-only refresh tool has no notice.
  const fields = (changes: Record<string, string[]>) =>
    Object.fromEntries(Object.entries(changes).filter(([name]) => names.has(name)));
  const notice = {
    ...toolUpdate,
    addedTools: toolUpdate.addedTools.filter((name) => names.has(name)),
    addedInputs: fields(toolUpdate.addedInputs),
    addedOutputs: fields(toolUpdate.addedOutputs),
    defaultForecastModels: names.has(forecastTool) ? toolUpdate.defaultForecastModels : undefined,
    addedForecastHourly: names.has(forecastTool) ? toolUpdate.addedForecastHourly : undefined,
  };
  return { type: 'text' as const, text: JSON.stringify(notice) };
}

function result<T extends object>(data: T | null, upperAir: boolean, notice: ReturnType<typeof updates>) {
  if (data === null) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: upperAir
            ? 'Unknown WMO station. Use get_upper_air_observations to find the WMO station ID.'
            : 'Station not found. Use search_stations to look up its JMA number.',
        },
      ],
    };
  }
  return {
    structuredContent: { ...data },
    content: [{ type: 'text' as const, text: JSON.stringify(data) }, notice],
  };
}

let tools: Parameters<RegisterTool>[] | undefined;
function definedTools() {
  if (!tools) {
    const defined: Parameters<RegisterTool>[] = [];
    registerTools(((...[name, config, read]: Parameters<RegisterTool>) => {
      const inputSchema = cacheJsonSchema(config.inputSchema);
      defined.push([name, { ...config, inputSchema, outputSchema: cacheJsonSchema(config.outputSchema) }, read]);
    }) as RegisterTool);
    tools = defined;
  }
  return tools;
}

const features = new Map<string, { names: ReadonlySet<string>; notice: ReturnType<typeof updates> }>();
function enabledTools(forecast: boolean, app: boolean) {
  const key = String(forecast) + '-' + app;
  let enabled = features.get(key);
  if (!enabled) {
    const names = new Set(definedTools().map(([name]) => name));
    names.add(snowCoverTool).add(liveCamerasTool);
    if (forecast) names.add(forecastTool).add(comparePlacesTool).add(weatherMapTool);
    if (app) names.add(avalancheTool).add(refreshAvalancheTool);
    enabled = { names, notice: updates(names) };
    features.set(key, enabled);
  }
  return enabled;
}

export function toolNames(forecast = false, app = false) {
  return enabledTools(forecast, app).names;
}

export function serverFor(
  env: Env,
  ctx: Pick<ExecutionContext, 'waitUntil'> & TracingContext,
  origin: string,
  record?: RequestRecord,
  request?: Request,
) {
  const server = new McpServer(serverInfo);
  const app = appEnabled(env);
  const { notice } = enabledTools(env.FORECAST_ENABLED === 'true', app);
  function registerTool<Input extends { lang?: 'ja' | 'en' }>(
    name: string,
    config: ToolConfig<Input>,
    read: (data: SnowData, args: Input) => Promise<object | null>,
  ) {
    server.registerTool(name, { ...config, annotations: readOnly }, async (args) => {
      const started = performance.now();
      let outcome = 'error';
      let cacheStatus: CacheStatus = 'bypass';
      try {
        const now = Date.now();
        const edge = typeof caches !== 'undefined' ? caches.default : undefined;
        // Validated arguments, with defaults applied, identify the result. The key follows the
        // same publication generation and time windows as the Web pages that cite the data, and
        // holds only a keyed digest of the arguments, since traces record cache key URLs.
        const keyUrl = new URL('/mcp/tools/' + name, origin);
        const generation = { rowsRead: 0 };
        record?.readers.push(generation);
        const upperAir = name.startsWith('get_upper_air_');
        const scope = { format: 'mcp', season: !upperAir, upperAir, privateInput: JSON.stringify(args) };
        const key = edge ? await cacheKey(env, keyUrl, now, scope, generation, { request, ctx }) : null;
        const cached = edge && key ? await edge.match(key.request) : undefined;
        if (cached) {
          console.log(JSON.stringify({ operation: 'mcp.cache_hit', rowsRead: 0, rowsWritten: 0 }));
          cacheStatus = 'hit';
          outcome = 'ok';
          return (await cached.json()) as ReturnType<typeof result>;
        }
        const data = new SnowData(env.DB, origin, args.lang, now, key?.bookmark);
        record?.readers.push(data);
        const response = result(await read(data, args), upperAir, notice);
        if (!response.isError) {
          outcome = 'ok';
          if (edge && key) {
            cacheStatus = 'miss';
            ctx.waitUntil(
              edge.put(key.request, Response.json(response, { headers: { 'Cache-Control': edgeCacheControl } })),
            );
          }
        }
        return response;
      } catch (error) {
        // The SDK answers a thrown error with a tool error result, so record it here. A RangeError
        // reports arguments outside what the data supports, which the Web pages answer with HTTP 400.
        if (!(error instanceof RangeError)) logError('mcp.tool', error, ctx);
        throw error;
      } finally {
        if (record) record.cache = cacheStatus;
        try {
          env.MCP_USAGE.writeDataPoint({
            indexes: [name],
            blobs: [outcome, cacheStatus],
            doubles: [performance.now() - started],
          });
        } catch {}
      }
    });
  }

  for (const tool of definedTools()) registerTool(...tool);
  registerLiveCameras(server, env, notice, record);
  registerSnowCover(server, env, origin, notice, record);
  if (env.FORECAST_ENABLED === 'true') {
    registerWeatherMap(server, env, origin, ctx, notice, record);
    const req = request ?? new Request(new URL('/mcp', origin));
    registerForecast(server, env, origin, req, ctx, notice);
    registerComparePlaces(server, env, origin, req, ctx, notice);
  }
  if (app) registerAvalanche(server, env, origin, notice);
  return server;
}
