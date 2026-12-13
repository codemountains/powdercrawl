/**
 * The request summary line, error lines and root span attributes that Workers Logs, Workers Traces
 * and their OpenTelemetry export carry. Every field holds a bounded name or a number: no IP address,
 * raw User-Agent, query string, tool argument or client metadata.
 */

import { RequestInputError } from '@powdercrawl/snow-data/query/filters';

export type Surface = 'web' | 'mcp' | 'limit';
export type CacheStatus = 'hit' | 'miss' | 'bypass';
/**
 * The budget that a request found used up (`apps/worker/src/rate-limit.ts`). `reads-shadow`
 * marks a request served over the D1 read budget while that budget only logs.
 */
export type Limit = 'requests' | 'reads' | 'reads-shadow';

/** Crawlers and agents that the operator compares, with catch-all groups for the rest. */
const clientFamilies = [
  ['googlebot', /Googlebot|Google-InspectionTool|GoogleOther|Storebot-Google|AdsBot-Google/i],
  ['bingbot', /bingbot|BingPreview/i],
  ['applebot', /Applebot/i],
  ['gptbot', /GPTBot/i],
  ['oai-searchbot', /OAI-SearchBot/i],
  ['chatgpt-user', /ChatGPT-User/i],
  ['openai-mcp', /openai-mcp/i],
  ['claudebot', /ClaudeBot|Claude-SearchBot/i],
  ['claude-user', /Claude-User/i],
  ['perplexitybot', /Perplexity(?:Bot|-User)/i],
  ['reflectionbot', /Reflectionbot/i],
  ['ahrefsbot', /AhrefsBot/i],
  ['mj12bot', /MJ12bot/i],
  ['semrushbot', /SemrushBot/i],
  ['exabot', /Exa(?:SearchBot|User)\//i],
  ['uptime-monitor', /Better ?Uptime|BetterStack/i],
  // The release verification and probe scripts (`scripts/release`), so alerts can leave them out.
  ['release-check', /powdercrawl-release-(?:verification|probe)/i],
  ['other-bot', /bot\b|bot\/|crawl|spider|slurp/i],
  ['browser', /^Mozilla\/5\.0 /],
] as const;

export type ClientFamily = (typeof clientFamilies)[number][0] | 'other';

/** A bounded name for the kind of client, so logs never hold the User-Agent itself. */
export function clientFamily(userAgent: string | null): ClientFamily {
  if (!userAgent) return 'other';
  for (const [family, pattern] of clientFamilies) if (pattern.test(userAgent)) return family;
  return 'other';
}

/** What the handlers learn about a request, gathered for its summary line. */
export interface RequestRecord {
  format?: string;
  lang?: string;
  cache?: CacheStatus;
  rpc?: string;
  tool?: string;
  /** Query contexts whose D1 rows read count toward this request. */
  readers: { rowsRead: number }[];
}

const records = new WeakMap<Request, RequestRecord>();

/** The record for one incoming request, shared by the entry point and the app that serves it. */
export function requestRecord(request: Request): RequestRecord {
  let record = records.get(request);
  if (!record) records.set(request, (record = { readers: [] }));
  return record;
}

/** The D1 rows that the queries and cache checks of a request have read so far. */
export function rowsReadBy(request: Request) {
  return requestRecord(request).readers.reduce((sum, reader) => sum + reader.rowsRead, 0);
}

/** The part of an execution context that tracing needs. Tests and Hono contexts may lack it. */
export type TracingContext = Partial<Pick<ExecutionContext, 'tracing'>>;

/** The execution context of a Hono request, or undefined when the app was called without one. */
export function executionContextOf(c: { executionCtx: object }): TracingContext | undefined {
  try {
    return c.executionCtx as TracingContext;
  } catch {
    return undefined;
  }
}

type Attributes = Record<string, string | number | boolean | undefined>;

/** Adds Powdercrawl attributes to the active span, which is the invocation's root span in a handler. */
function annotate(ctx: TracingContext | undefined, attributes: Attributes) {
  try {
    const span = ctx?.tracing?.getActiveSpan();
    if (!span) return;
    const prefixed: Attributes = {};
    for (const [key, value] of Object.entries(attributes)) {
      if (value !== undefined) prefixed['powdercrawl.' + key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())] = value;
    }
    span.setAttributes(prefixed);
  } catch {
    // Tracing must never change the response.
  }
}

export interface RequestSummary {
  surface: Surface;
  route: string;
  request: Request;
  status: number;
  startedAt: number;
  isolateFirst: boolean;
  mcpColdStart?: boolean;
  limit?: Limit;
}

/** Writes the one summary line of an HTTP request and puts the same fields on the trace. */
export function logRequest(summary: RequestSummary, ctx?: TracingContext) {
  try {
    const record = requestRecord(summary.request);
    const fields = {
      surface: summary.surface,
      route: summary.route,
      method: summary.request.method,
      status: summary.status,
      format: record.format,
      lang: record.lang,
      cache: record.cache,
      rpc: record.rpc,
      tool: record.tool,
      client: clientFamily(summary.request.headers.get('User-Agent')),
      rowsRead: rowsReadBy(summary.request),
      durationMs: Date.now() - summary.startedAt,
      isolateFirst: summary.isolateFirst,
      mcpColdStart: summary.mcpColdStart,
      limit: summary.limit,
    };
    console.log(JSON.stringify({ operation: 'request', ...fields }));
    annotate(ctx, fields);
  } catch {
    // Logging must preserve the response.
  }
}

/**
 * Describes an error without its stack. Error messages in this code base include request input only
 * in a RequestInputError, which quotes it for the client and is described here by its summary.
 */
export function errorFields(error: unknown) {
  if (error instanceof RequestInputError) return { name: error.name, message: error.summary };
  return error instanceof Error
    ? { name: error.name, message: error.message.slice(0, 300) }
    : { name: typeof error, message: String(error).slice(0, 300) };
}

/** Records an error that the app turns into a response, so it is not lost with the response. */
export function logError(surface: string, error: unknown, ctx?: TracingContext) {
  try {
    const fields = errorFields(error);
    console.error(JSON.stringify({ operation: 'error', surface, error: fields }));
    const span = ctx?.tracing?.getActiveSpan();
    span?.recordException(fields);
    span?.setStatus({ code: 'error', message: fields.name });
  } catch {
    // Logging must preserve the response.
  }
}

/** JSON-RPC methods that Powdercrawl names in logs. Any other method is logged as `other`. */
const rpcMethods = new Set([
  'initialize',
  'ping',
  'tools/list',
  'tools/call',
  'resources/list',
  'resources/templates/list',
  'prompts/list',
  'completion/complete',
  'logging/setLevel',
  'notifications/initialized',
  'notifications/cancelled',
  'notifications/progress',
  'notifications/roots/list_changed',
]);

/** The JSON-RPC method and, for a known tool, its name. Arguments and `_meta` are never read. */
export function describeRpc(message: unknown, toolNames: ReadonlySet<string>): { rpc: string; tool?: string } {
  if (Array.isArray(message)) return { rpc: 'batch' };
  if (typeof message !== 'object' || message === null) return { rpc: 'invalid' };
  const { method, params } = message as { method?: unknown; params?: unknown };
  if (typeof method !== 'string') return { rpc: 'result' in message || 'error' in message ? 'response' : 'invalid' };
  if (!rpcMethods.has(method)) return { rpc: 'other' };
  if (method !== 'tools/call') return { rpc: method };
  const name = typeof params === 'object' && params !== null ? (params as { name?: unknown }).name : undefined;
  return { rpc: method, tool: typeof name === 'string' && toolNames.has(name) ? name : 'unknown' };
}
