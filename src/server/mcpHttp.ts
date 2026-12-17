import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { errorMessage } from './errors.js';
import { logError } from './logger.js';
import { createMcpServer, type McpServerOptions } from './mcpServer.js';

/**
 * MCP over HTTP (streamable HTTP, stateless): a fresh server and transport per POST, torn down
 * when the response stream ends. Progress notifications of a long `transcribe` go out on that
 * same SSE response, so nothing needs a session.
 *
 * GET answers 405 on purpose: a stateless server never pushes anything, so an SSE stream opened
 * by GET would hang until a proxy kills it. The spec allows 405 for that.
 */

export const MCP_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, mcp-session-id, Last-Event-ID, mcp-protocol-version',
  'Access-Control-Expose-Headers': 'mcp-session-id, mcp-protocol-version',
};

export const MCP_AUTH_PREFIX = '/mcp/auth/';

/** `/mcp/auth/<key>` → key: for clients that cannot send headers (ChatGPT connectors) */
export function extractPathKey(pathname: string): string | null {
  if (!pathname.startsWith(MCP_AUTH_PREFIX)) return null;
  return pathname.slice(MCP_AUTH_PREFIX.length).replace(/\/+$/, '') || null;
}

export function isMcpPath(pathname: string): boolean {
  return pathname === '/mcp' || pathname.startsWith(MCP_AUTH_PREFIX);
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(MCP_CORS_HEADERS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

function rpcError(message: string, status: number, headers: Record<string, string> = {}) {
  return withCors(
    new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    }),
  );
}

/** The MCP method and tool a request carries, for the request log */
export async function describeMcpRequest(
  request: Request,
): Promise<{ tool?: string; toolArgs?: Record<string, unknown> }> {
  if (request.method !== 'POST') return {};
  try {
    const body = (await request.clone().json()) as {
      method?: string;
      params?: { name?: string; arguments?: Record<string, unknown> };
    };
    if (body.method === 'tools/call') {
      return { tool: body.params?.name, toolArgs: body.params?.arguments };
    }
    return { tool: body.method };
  } catch {
    return {};
  }
}

/** The tool error (`isError: true`) inside an SSE answer, for the request log */
export function extractToolError(sse: string): string | undefined {
  for (const match of sse.matchAll(/^data: (.+)$/gm)) {
    try {
      const body = JSON.parse(match[1]) as {
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
        error?: { message?: string };
      };
      if (body.error?.message) return body.error.message;
      if (body.result?.isError) return body.result.content?.[0]?.text ?? 'tool error';
    } catch {}
  }
  return undefined;
}

/**
 * Handles one MCP request. `onDone` fires once the (streamed) answer is fully written or the
 * client left: an MCP call is "done" only then, so that is when its log line is written.
 */
export async function handleMcpRequest(
  request: Request,
  options: McpServerOptions,
  onDone: (info: { toolError?: string }) => void = () => {},
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    onDone({});
    return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
  }
  if (request.method === 'GET') {
    onDone({});
    return rpcError('This endpoint does not offer server-initiated SSE streams', 405, {
      Allow: 'POST, DELETE, OPTIONS',
    });
  }

  const transport = new WebStandardStreamableHTTPServerTransport();
  const server = createMcpServer(options);
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    transport.close().catch(() => {});
    server.close().catch(() => {});
  };

  let response: Response;
  try {
    await server.connect(transport);
    response = await transport.handleRequest(request);
  } catch (error) {
    cleanup();
    logError('MCP request failed', error);
    onDone({ toolError: errorMessage(error) });
    return rpcError(`MCP request failed: ${errorMessage(error)}`, 500);
  }
  if (!response.body) {
    cleanup();
    onDone({});
    return withCors(response);
  }
  // Tear the server down and log once the stream is done, whether it ended or the client left
  const decoder = new TextDecoder();
  let sse = '';
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      sse += decoder.decode(chunk, { stream: true });
      controller.enqueue(chunk);
    },
    flush() {
      cleanup();
      onDone({ toolError: extractToolError(sse) });
    },
  });
  response.body.pipeTo(writable).catch((error) => {
    cleanup();
    onDone({ toolError: `client left mid-stream: ${errorMessage(error)}` });
  });
  return withCors(new Response(readable, { status: response.status, headers: response.headers }));
}
