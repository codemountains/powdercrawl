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
import { describeRpc, executionContextOf, logError, requestRecord, type TracingContext } from '../observability';
import { serverFor, toolNames } from './server';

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
  app.onError((error, c) => {
    logError('mcp', error, executionContextOf(c));
    return Response.json(internalError, { status: 500 });
  });
  return app;
}

interface PostBody {
  /** The parsed JSON-RPC message, or undefined when the body is missing, too large or not JSON. */
  message?: unknown;
  /** Options for the legacy transport when the message uses it. */
  legacy?: { parsedBody?: unknown };
}

// Only single messages can use the legacy transport. The strict handler rejects batches.
async function readPost(request: Request): Promise<PostBody> {
  const body = await readRequestBody(request.clone()).catch(() => null);
  if (!body || body.tooLarge) return {};
  let message: unknown;
  try {
    message = JSON.parse(body.text);
  } catch {
    // Let the legacy transport apply its header checks and return its usual parse error.
    return { legacy: {} };
  }
  if (!Array.isArray(message) && (await isLegacyRequest(request, message))) {
    return { message, legacy: { parsedBody: message } };
  }
  return { message };
}

type McpContext = Pick<ExecutionContext, 'waitUntil'> & TracingContext;

async function serveMcp(request: Request, env: Env, ctx: McpContext) {
  const origin = new URL(request.url).origin;
  const record = requestRecord(request);
  const createServer = () => serverFor(env, ctx, origin, record);
  const post = request.method === 'POST' ? await readPost(request) : undefined;
  // The request summary names the method and a registered tool, never arguments or client metadata.
  if (post) Object.assign(record, describeRpc(post.message, toolNames()));
  // The SDK handler's responseMode only applies to modern requests.
  if (post?.legacy) return legacyJsonResponse(request, createServer(), post.legacy, ctx);
  // Only POSTs have already been classified. Let the SDK answer legacy GET and DELETE.
  return createMcpHandler(createServer, { legacy: request.method === 'POST' ? 'reject' : 'stateless' }).fetch(request);
}

async function legacyJsonResponse(
  request: Request,
  server: McpServer,
  options: { parsedBody?: unknown },
  ctx: McpContext,
) {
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
  } catch (error) {
    logError('mcp', error, ctx);
    return Response.json(internalError, { status: 500 });
  } finally {
    request.signal.removeEventListener('abort', onAbort);
    await server.close();
  }
}
