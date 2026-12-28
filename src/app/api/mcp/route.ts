import crypto from "crypto";
import { NextResponse } from "next/server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  getMcpMaxBodyBytes,
  isMcpEnabled,
  isMcpWritesEnabled,
  validateMcpHostAndOrigin,
} from "@/lib/mcp/config";
import { authenticateMcpBearer } from "@/lib/mcp/auth";
import { recordAgentTokenEvent } from "@/lib/mcp/activity";
import { createMcpServerForToken } from "@/lib/mcp/server";
import { isToolAuthorized, MCP_TOOL_MAP } from "@/lib/mcp/registry";
import { getClientIp, limit as checkRateLimit } from "@/lib/rate-limit";
import { logServerError } from "@/lib/logging";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function withSecurityHeaders(
  response: Response,
  requestId: string
): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store, max-age=0");
  headers.set("Pragma", "no-cache");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Request-Id", requestId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonError(
  status: number,
  message: string,
  requestId: string,
  extraHeaders?: Record<string, string>
): Response {
  return withSecurityHeaders(
    NextResponse.json({ error: message }, { status, headers: extraHeaders }),
    requestId
  );
}

function jsonRpcError(
  status: number,
  id: string | number | null,
  code: number,
  message: string,
  requestId: string
): Response {
  return withSecurityHeaders(
    NextResponse.json(
      { jsonrpc: "2.0", id, error: { code, message } },
      { status }
    ),
    requestId
  );
}

async function readBoundedBody(
  request: Request,
  maxBytes: number
): Promise<
  | { ok: true; text: string }
  | { ok: false; status: 413; error: string }
> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: `Request body exceeds maximum size of ${maxBytes} bytes`,
      };
    }
  }

  if (!request.body) {
    return { ok: true, text: "" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return {
            ok: false,
            status: 413,
            error: `Request body exceeds maximum size of ${maxBytes} bytes`,
          };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, text: new TextDecoder("utf-8").decode(combined) };
}

function normalizeAcceptForTransport(request: Request): Request {
  const accept = request.headers.get("accept")?.trim() ?? "";
  // Standard MCP clients send both. Only widen empty, */*, or plain application/json
  // so explicit incompatible headers (e.g. text/plain) remain rejected with 406.
  if (
    accept === "" ||
    accept === "*/*" ||
    accept.toLowerCase() === "application/json"
  ) {
    const headers = new Headers(request.headers);
    headers.set("accept", "application/json, text/event-stream");
    return new Request(request.url, {
      method: request.method,
      headers,
    });
  }
  return request;
}

async function runPreamble(request: Request, requestId: string) {
  if (!isMcpEnabled()) {
    return {
      ok: false as const,
      response: jsonError(503, "MCP server is disabled", requestId),
    };
  }

  const originCheck = validateMcpHostAndOrigin(request);
  if (!originCheck.ok) {
    return {
      ok: false as const,
      response: jsonError(403, originCheck.error, requestId),
    };
  }

  const ip = getClientIp(request);
  const ipLimit = await checkRateLimit("mcpIp", ip);
  if (!ipLimit.success) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((ipLimit.reset - Date.now()) / 1000)
    );
    return {
      ok: false as const,
      response: jsonError(
        429,
        "Too many requests. Please slow down and try again shortly.",
        requestId,
        { "Retry-After": String(retryAfterSec) }
      ),
    };
  }

  return { ok: true as const };
}

async function authenticateAndLimit(request: Request, requestId: string) {
  const auth = await authenticateMcpBearer(request);
  if (!auth) {
    return {
      ok: false as const,
      response: jsonError(
        401,
        "Valid bearer agent token required",
        requestId,
        { "WWW-Authenticate": 'Bearer realm="OtterMint MCP"' }
      ),
    };
  }

  const tokenLimit = await checkRateLimit("mcpToken", auth.rateLimitKey);
  if (!tokenLimit.success) {
    await recordAgentTokenEvent(auth.userId, {
      tokenId: auth.tokenId,
      oauthClientId: auth.oauthClientId,
      toolName: "mcp:transport",
      outcome: "rate_limited",
      requestId,
    });
    const retryAfterSec = Math.max(
      1,
      Math.ceil((tokenLimit.reset - Date.now()) / 1000)
    );
    return {
      ok: false as const,
      response: jsonError(
        429,
        "Too many requests for this agent token.",
        requestId,
        { "Retry-After": String(retryAfterSec) }
      ),
    };
  }

  return { ok: true as const, auth };
}

function checkDirectToolAuthorization(
  parsedBody: unknown,
  auth: NonNullable<Awaited<ReturnType<typeof authenticateMcpBearer>>>,
  writesEnabled: boolean
):
  | { allowed: true }
  | {
      allowed: false;
      id: string | number | null;
      toolName: string;
      message: string;
    } {
  const messages = Array.isArray(parsedBody) ? parsedBody : [parsedBody];

  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const record = msg as Record<string, unknown>;
    if (record.method !== "tools/call") continue;

    const params = record.params as Record<string, unknown> | undefined;
    const toolName =
      typeof params?.name === "string" ? params.name : "unknown_tool";
    const id =
      typeof record.id === "string" || typeof record.id === "number"
        ? record.id
        : null;
    const args =
      params?.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : undefined;

    const tool = MCP_TOOL_MAP.get(toolName);
    if (!tool) {
      return {
        allowed: false,
        id,
        toolName,
        message: `Tool "${toolName}" is not available or not authorized`,
      };
    }

    const decision = isToolAuthorized(tool, auth, { writesEnabled, args });
    if (!decision.allowed) {
      return {
        allowed: false,
        id,
        toolName,
        message: decision.reason,
      };
    }
  }

  return { allowed: true };
}

export async function POST(request: Request): Promise<Response> {
  const requestId = crypto.randomUUID();
  const preamble = await runPreamble(request, requestId);
  if (!preamble.ok) return preamble.response;

  const bodyRead = await readBoundedBody(request, getMcpMaxBodyBytes());
  if (!bodyRead.ok) {
    return jsonError(bodyRead.status, bodyRead.error, requestId);
  }

  let parsedBody: unknown;
  try {
    parsedBody = bodyRead.text.length > 0 ? JSON.parse(bodyRead.text) : null;
  } catch {
    return jsonRpcError(400, null, -32700, "Parse error: invalid JSON", requestId);
  }

  if (parsedBody === null || (typeof parsedBody !== "object")) {
    return jsonRpcError(400, null, -32600, "Invalid JSON-RPC request", requestId);
  }

  const authCheck = await authenticateAndLimit(request, requestId);
  if (!authCheck.ok) return authCheck.response;
  const auth = authCheck.auth;

  const writesEnabled = isMcpWritesEnabled();
  const toolAuth = checkDirectToolAuthorization(parsedBody, auth, writesEnabled);
  if (!toolAuth.allowed) {
    await recordAgentTokenEvent(auth.userId, {
      tokenId: auth.tokenId,
      oauthClientId: auth.oauthClientId,
      toolName: toolAuth.toolName,
      outcome: "denied",
      requestId,
    });
    return jsonRpcError(403, toolAuth.id, -32003, toolAuth.message, requestId);
  }

  const server = createMcpServerForToken(auth, { writesEnabled, requestId });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    const response = await transport.handleRequest(
      normalizeAcceptForTransport(request),
      { parsedBody }
    );
    return withSecurityHeaders(response, requestId);
  } catch (error) {
    logServerError("MCP request handling failed", error);
    return jsonRpcError(500, null, -32603, "Internal MCP server error", requestId);
  } finally {
    await server.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
}

export async function GET(request: Request): Promise<Response> {
  const requestId = crypto.randomUUID();
  const preamble = await runPreamble(request, requestId);
  if (!preamble.ok) return preamble.response;

  const authCheck = await authenticateAndLimit(request, requestId);
  if (!authCheck.ok) return authCheck.response;

  return jsonError(
    405,
    "Method Not Allowed: /api/mcp operates in stateless JSON POST mode",
    requestId,
    { Allow: "POST" }
  );
}

export async function DELETE(request: Request): Promise<Response> {
  const requestId = crypto.randomUUID();
  const preamble = await runPreamble(request, requestId);
  if (!preamble.ok) return preamble.response;

  const authCheck = await authenticateAndLimit(request, requestId);
  if (!authCheck.ok) return authCheck.response;

  return jsonError(
    405,
    "Method Not Allowed: /api/mcp operates in stateless JSON POST mode",
    requestId,
    { Allow: "POST" }
  );
}

export async function OPTIONS(request: Request): Promise<Response> {
  const requestId = crypto.randomUUID();
  const preamble = await runPreamble(request, requestId);
  if (!preamble.ok) return preamble.response;

  return jsonError(
    405,
    "Method Not Allowed: /api/mcp operates in stateless JSON POST mode",
    requestId,
    { Allow: "POST" }
  );
}
