import { McpServer, type StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { SnowData } from '@powdercrawl/snow-data/query';
import type { Env } from '../env';
import { type CacheStatus, logError, type RequestRecord, type TracingContext } from '../observability';
import { cacheKey, edgeCacheControl } from '../web/cache';
import { serverInfo } from './info';
import { type RegisterTool, registerTools, type ToolConfig } from './tools';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function result<T extends object>(data: T | null, upperAir: boolean) {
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
  return { structuredContent: { ...data }, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}

type JsonSchemaOptions = Parameters<StandardSchemaWithJSON['~standard']['jsonSchema']['input']>[0];

// The SDK converts tool schemas to JSON Schema on each server for tools/list and tools/call, and every
// request has its own server. Keep each conversion for the isolate. Validation stays with the schema.
export function cacheJsonSchema<Input, Output>(
  schema: StandardSchemaWithJSON<Input, Output>,
): StandardSchemaWithJSON<Input, Output> {
  const standard = schema['~standard'];
  const cached = (io: 'input' | 'output') => {
    const byTarget = new Map<string, Record<string, unknown>>();
    return (options: JsonSchemaOptions) => {
      // Other options can change the result, so only a conversion for a target alone is cached.
      if (Object.keys(options).some((key) => key !== 'target')) return standard.jsonSchema[io](options);
      let json = byTarget.get(options.target);
      if (!json) byTarget.set(options.target, (json = standard.jsonSchema[io](options)));
      return json;
    };
  };
  return {
    '~standard': {
      version: standard.version,
      vendor: standard.vendor,
      validate: standard.validate,
      jsonSchema: { input: cached('input'), output: cached('output') },
    },
  };
}

// Tool definitions do not depend on the request. Build their schemas once per isolate, not per server.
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

/** Names of the registered tools, the only tool names that logs record. */
let names: ReadonlySet<string> | undefined;
export function toolNames() {
  names ??= new Set(definedTools().map(([name]) => name));
  return names;
}

export function serverFor(
  env: Env,
  ctx: Pick<ExecutionContext, 'waitUntil'> & TracingContext,
  origin: string,
  record?: RequestRecord,
) {
  const server = new McpServer(serverInfo);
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
        const key = edge ? await cacheKey(env, keyUrl, now, scope, generation) : null;
        const cached = edge && key ? await edge.match(key) : undefined;
        if (cached) {
          // Release reports tell an edge answer from a missing query log by this line.
          console.log(JSON.stringify({ operation: 'mcp.cache_hit', rowsRead: 0, rowsWritten: 0 }));
          cacheStatus = 'hit';
          outcome = 'ok';
          return (await cached.json()) as ReturnType<typeof result>;
        }
        const data = new SnowData(env.DB, origin, args.lang, now);
        record?.readers.push(data);
        const response = result(await read(data, args), upperAir);
        if (!response.isError) {
          outcome = 'ok';
          if (edge && key) {
            cacheStatus = 'miss';
            ctx.waitUntil(edge.put(key, Response.json(response, { headers: { 'Cache-Control': edgeCacheControl } })));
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
        } catch {
          // Telemetry must preserve the result of the tool call, including its original error.
        }
      }
    });
  }

  for (const tool of definedTools()) registerTool(...tool);
  return server;
}
