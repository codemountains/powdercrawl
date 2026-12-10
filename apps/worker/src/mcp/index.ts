import { hostHeaderValidation, localhostHostValidation } from '@modelcontextprotocol/hono';
import {
  createMcpHandler,
  isLegacyRequest,
  localhostAllowedHostnames,
  type McpServer,
  readRequestBody,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Env } from '../env';
import { serverFor } from './server';

const internalError = { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal server error' } };

export function createMcpApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.use(
    '/mcp',
    // Public read-only data without credentials: a browser Origin grants nothing a plain HTTP client lacks.
    cors({
      origin: '*',
      allowHeaders: [
        'Content-Type',
        'Accept',
        'Authorization',
        'mcp-session-id',
        'MCP-Protocol-Version',
        'Mcp-Method',
        'Mcp-Name',
      ],
      allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      exposeHeaders: ['mcp-session-id'],
      maxAge: 86400,
    }),
  );
  // Reject DNS rebinding on hosts that Cloudflare does not route by custom domain.
  const localhost = localhostHostValidation();
  app.use('/mcp', (c, next) => {
    const { hostname } = new URL(c.req.url);
    if (localhostAllowedHostnames().includes(hostname)) return localhost(c, next);
    if (hostname.endsWith('.workers.dev')) return hostHeaderValidation([hostname])(c, next);
    return next();
  });
  app.all('/mcp', (c) => serveMcp(c.req.raw, c.env, c.executionCtx));
  app.onError(() => Response.json(internalError, { status: 500 }));
  return app;
}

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

async function serveMcp(request: Request, env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>) {
  const origin = new URL(request.url).origin;
  const createServer = () => serverFor(env, ctx, origin);
  const legacyOptions = request.method === 'POST' ? await legacyPostOptions(request) : undefined;
  // The SDK handler's responseMode only applies to modern requests.
  if (legacyOptions) return legacyJsonResponse(request, createServer(), legacyOptions);
  // Only POSTs have already been classified. Let the SDK answer legacy GET and DELETE.
  return createMcpHandler(createServer, { legacy: request.method === 'POST' ? 'reject' : 'stateless' }).fetch(request);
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
    return Response.json(internalError, { status: 500 });
  } finally {
    request.signal.removeEventListener('abort', onAbort);
    await server.close();
  }
}
