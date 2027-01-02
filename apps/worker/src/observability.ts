/**
 * The request summary line, error lines and root span attributes that Workers Logs, Workers Traces
 * and their OpenTelemetry export carry. Every field holds a bounded name or a number: no IP address,
 * raw User-Agent, query string, tool argument or client metadata.
 */

import { RequestInputError } from '@powdercrawl/snow-data/query/filters';

export type Surface = 'web' | 'mcp' | 'limit';
export type CacheStatus = 'hit' | 'miss' | 'bypass';
export type Limit = 'requests' | 'tiles' | 'weather-map' | 'reads' | 'reads-shadow';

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
  ['serankingbot', /SERankingBacklinksBot/i],
  ['meta-externalagent', /meta-externalagent/i],
  ['exabot', /Exa(?:SearchBot|User)\//i],
  ['uptime-monitor', /Better ?Uptime|BetterStack/i],
  ['release-check', /powdercrawl-release-(?:verification|probe)/i],
  ['other-bot', /bot\b|bot\/|crawl|spider|slurp/i],
  ['browser', /^Mozilla\/5\.0 /],
] as const;

export type ClientFamily = (typeof clientFamilies)[number][0] | 'other';

export function clientFamily(userAgent: string | null): ClientFamily {
  if (!userAgent) return 'other';
  for (const [family, pattern] of clientFamilies) if (pattern.test(userAgent)) return family;
  return 'other';
}

/**
 * Whether a browser says it is opening this page. Browsers set these headers themselves, and most
 * clients that only copy a browser's User-Agent leave them out. Prefetched pages do not count.
 */
export function isNavigation(headers: Headers) {
  return (
    headers.get('Sec-Fetch-Mode') === 'navigate' &&
    headers.get('Sec-Fetch-Dest') === 'document' &&
    !headers.has('Sec-Purpose')
  );
}

export interface RequestRecord {
  format?: string;
  lang?: string;
  cache?: CacheStatus;
  rpc?: string;
  tool?: string;
  readers: { rowsRead: number }[];
}

const records = new WeakMap<Request, RequestRecord>();

export function requestRecord(request: Request): RequestRecord {
  let record = records.get(request);
  if (!record) records.set(request, (record = { readers: [] }));
  return record;
}

export function rowsReadBy(request: Request) {
  return requestRecord(request).readers.reduce((sum, reader) => sum + reader.rowsRead, 0);
}

export type TracingContext = Partial<Pick<ExecutionContext, 'tracing'>>;

export function executionContextOf(c: { executionCtx: object }): TracingContext | undefined {
  try {
    return c.executionCtx as TracingContext;
  } catch {
    return undefined;
  }
}

type Attributes = Record<string, string | number | boolean | undefined>;

function annotate(ctx: TracingContext | undefined, attributes: Attributes) {
  try {
    const span = ctx?.tracing?.getActiveSpan();
    if (!span) return;
    const prefixed: Attributes = {};
    for (const [key, value] of Object.entries(attributes)) {
      if (value !== undefined) prefixed['powdercrawl.' + key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())] = value;
    }
    span.setAttributes(prefixed);
  } catch {}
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
      navigation: isNavigation(summary.request.headers) || undefined,
      rowsRead: rowsReadBy(summary.request),
      durationMs: Date.now() - summary.startedAt,
      isolateFirst: summary.isolateFirst,
      mcpColdStart: summary.mcpColdStart,
      limit: summary.limit,
    };
    console.log(JSON.stringify({ operation: 'request', ...fields }));
    annotate(ctx, fields);
  } catch {}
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

export function logError(surface: string, error: unknown, ctx?: TracingContext) {
  try {
    const fields = errorFields(error);
    console.error(JSON.stringify({ operation: 'error', surface, error: fields }));
    const span = ctx?.tracing?.getActiveSpan();
    span?.recordException(fields);
    span?.setStatus({ code: 'error', message: fields.name });
  } catch {}
}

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
