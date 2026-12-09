import {
  hostHeaderValidationResponse,
  isLegacyRequest,
  localhostAllowedHostnames,
  type McpServer,
  readRequestBody,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import type { Env } from '../env';
import { serverFor } from './server';

// Only single messages can use the legacy transport. The strict handler rejects batches.
async function legacyPostOptions(request: Request) {
  const body = await readRequestBody(request.clone()).catch(() => null);
  if (!body || body.tooLarge) return;
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(body.text);
  } catch {
    // Let the legacy transport apply its header checks and return its usual parse error.
    return {};
  }
  if (!Array.isArray(parsedBody) && (await isLegacyRequest(request, parsedBody))) return { parsedBody };
}

export async function serveMcp(request: Request, env: Env, ctx: ExecutionContext) {
  const origin = new URL(request.url).origin;
  const createServer = () => serverFor(env, ctx, origin);
  const legacyOptions = request.method === 'POST' ? await legacyPostOptions(request) : undefined;
  if (legacyOptions) {
    // The Agents handler's responseMode only applies to modern requests.
    const hostname = new URL(origin).hostname;
    const localHosts = localhostAllowedHostnames();
    const allowedHosts = localHosts.includes(hostname)
      ? localHosts
      : hostname.endsWith('.workers.dev')
        ? [hostname]
        : undefined;
    const rejection = allowedHosts && hostHeaderValidationResponse(request, allowedHosts);
    const response = rejection ?? (await legacyJsonResponse(request, createServer(), legacyOptions));
    response.headers.set('Access-Control-Allow-Origin', '*');
    return response;
  }
  return createMcpHandler(createServer, {
    // Only POSTs have already been classified. Let Agents handle preflights and legacy GET/DELETE.
    legacy: request.method === 'POST' ? 'reject' : 'stateless',
    // Public read-only data without credentials: a browser Origin grants nothing a plain HTTP client lacks.
    allowedOriginHostnames: '*',
  })(request, env, ctx);
}

async function legacyJsonResponse(request: Request, server: McpServer, options: { parsedBody?: unknown }) {
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    sessionIdGenerator: undefined,
  });
  let onAbort!: () => void;
  const aborted = new Promise<Response>((resolve) => {
    onAbort = () => resolve(new Response(null, { status: 499 }));
  });
  try {
    await server.connect(transport);
    if (request.signal.aborted) return new Response(null, { status: 499 });
    request.signal.addEventListener('abort', onAbort, { once: true });
    return await Promise.race([transport.handleRequest(request, options), aborted]);
  } catch {
    return Response.json(
      { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal server error' } },
      { status: 500 },
    );
  } finally {
    request.signal.removeEventListener('abort', onAbort);
    await server.close();
  }
}
