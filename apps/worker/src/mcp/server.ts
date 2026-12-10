import { McpServer } from '@modelcontextprotocol/server';
import { SnowData } from '@powdercrawl/snow-data/query';
import type * as z from 'zod';
import type { Env } from '../env';
import { cacheKey, edgeCacheControl } from '../web/cache';
import { serverInfo } from './info';
import { type RegisterTool, registerTools } from './tools';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function result<T extends object>(data: T | null) {
  if (data === null) {
    return {
      isError: true,
      content: [{ type: 'text' as const, text: 'Station not found. Use search_stations to look up its JMA number.' }],
    };
  }
  return { structuredContent: { ...data }, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}

// Tool definitions do not depend on the request. Build their schemas once per isolate, not per server.
let tools: Parameters<RegisterTool>[] | undefined;
function definedTools() {
  if (!tools) {
    const defined: Parameters<RegisterTool>[] = [];
    registerTools(((...tool: Parameters<RegisterTool>) => defined.push(tool)) as RegisterTool);
    tools = defined;
  }
  return tools;
}

export function serverFor(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>, origin: string) {
  const server = new McpServer(serverInfo);
  function registerTool<Input extends { lang?: 'ja' | 'en' }>(
    name: string,
    config: { title: string; description: string; inputSchema: z.ZodType<Input>; outputSchema: z.ZodType },
    read: (data: SnowData, args: Input) => Promise<object | null>,
  ) {
    server.registerTool(name, { ...config, annotations: readOnly }, async (args) => {
      const started = performance.now();
      let outcome = 'error';
      let cacheStatus = 'bypass';
      try {
        const now = Date.now();
        const edge = typeof caches !== 'undefined' ? caches.default : undefined;
        // Validated arguments, with defaults applied, identify the result. The key follows the
        // same publication generation and time windows as the Web pages that cite the data.
        const keyUrl = new URL('/mcp/tools/' + name, origin);
        keyUrl.searchParams.set('args', JSON.stringify(args));
        const key = edge ? await cacheKey(env, keyUrl, now, { format: 'mcp', season: true }) : null;
        const cached = edge && key ? await edge.match(key) : undefined;
        if (cached) {
          // Release reports tell an edge answer from a missing query log by this line.
          console.log(JSON.stringify({ operation: 'mcp.cache_hit', rowsRead: 0, rowsWritten: 0 }));
          cacheStatus = 'hit';
          outcome = 'ok';
          return (await cached.json()) as ReturnType<typeof result>;
        }
        const response = result(await read(new SnowData(env.DB, origin, args.lang, now), args));
        if (!response.isError) {
          outcome = 'ok';
          if (edge && key) {
            cacheStatus = 'miss';
            ctx.waitUntil(edge.put(key, Response.json(response, { headers: { 'Cache-Control': edgeCacheControl } })));
          }
        }
        return response;
      } finally {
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
