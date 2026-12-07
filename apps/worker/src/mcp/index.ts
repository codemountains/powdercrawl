import {
  hostHeaderValidationResponse,
  isLegacyRequest,
  localhostAllowedHostnames,
  type McpServer,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import type { Env } from '../env';
import { serverFor } from './server';

export async function serveMcp(request: Request, env: Env, ctx: ExecutionContext, rateLimitKey: string) {
  const origin = new URL(request.url).origin;
  // The HTTP limiter has already counted one call. Claim it before any batch handler can await.
  let firstQuery = true;
  async function allowQuery() {
    if (firstQuery) {
      firstQuery = false;
      return true;
    }
    return (await env.REQUEST_LIMIT.limit({ key: rateLimitKey })).success;
  }
  const createServer = () => serverFor(env, ctx, origin, allowQuery);
  if (request.method === 'POST' && (await isLegacyRequest(request))) {
    // The Agents handler's responseMode only applies to modern requests.
    const hostname = new URL(origin).hostname;
    const localHosts = localhostAllowedHostnames();
    const allowedHosts = localHosts.includes(hostname)
      ? localHosts
      : hostname.endsWith('.workers.dev')
        ? [hostname]
        : undefined;
    const rejection = allowedHosts && hostHeaderValidationResponse(request, allowedHosts);
    const response = rejection ?? (await legacyJsonResponse(request, createServer()));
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

async function legacyJsonResponse(request: Request, server: McpServer) {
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
    return await Promise.race([transport.handleRequest(request), aborted]);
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
