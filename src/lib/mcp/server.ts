// MCP method dispatch. Pure functions: take a parsed JSON-RPC request, return
// the corresponding JSON-RPC response (or `null` for notifications, which
// produce no reply per JSON-RPC 2.0 §4.1). No I/O, no streaming — this server
// runs in stateless Streamable HTTP mode on Cloudflare Workers.
//
// It speaks two forms of MCP, and each request says which one it's in:
//   - handleRpc: 2025-06-18 and earlier, where a client opens with `initialize`.
//   - handleModernRpc: 2026-07-28, which has no handshake. Every request carries
//     its version in `_meta`, repeats the method in HTTP headers, and can ask
//     what the server supports with `server/discover`.
// Where the 2026-07-28 spec leaves room, the status and error codes follow the
// official server library (@modelcontextprotocol/server 2.6).

import {
  ERR,
  rpcError,
  success,
  type JsonRpcId,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./protocol";
import { findTool, TOOLS } from "./tools";

// Protocol versions we accept on `initialize`. If the client requests one
// of these, we echo it back. Otherwise we respond with our preferred version
// and let the client decide whether to continue (per MCP spec §lifecycle).
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26"];
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

// Versions without the `initialize` handshake. `server/discover` lists only
// these: a client that wants an older one opens with `initialize` instead.
const MODERN_PROTOCOL_VERSIONS = ["2026-07-28"];

const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

// How long a client may reuse the tool list. It only changes with a release.
const LIST_TTL_MS = 60 * 60 * 1000;

export const SERVER_INFO = {
  name: "dlptest-mcp",
  title: "DLP Test Synthetic Data Server",
  version: "1.1.0",
} as const;

const SERVER_INSTRUCTIONS =
  "This MCP server returns SYNTHETIC test data only — never real PII. " +
  "It exists to give DLP, CASB, and endpoint inspection products a known-safe " +
  "public target for testing inspection of MCP (agentic) traffic. All tools " +
  "return fake data that is structurally valid for its type (Luhn-valid CCNs, " +
  "ABA-valid routing numbers, mod-11-valid NHS numbers, etc.) but does not " +
  "correspond to any real person or account. See https://dlptest.com/mcp/ for " +
  "details.";

export function handleRpc(req: unknown, httpRequest?: Request): JsonRpcResponse | null {
  // Validate envelope shape before we trust any field.
  if (typeof req !== "object" || req === null || Array.isArray(req)) {
    return rpcError(null, ERR.INVALID_REQUEST, "request must be a JSON object");
  }
  const r = req as Partial<JsonRpcRequest> & Record<string, unknown>;
  const isNotification = !("id" in r);
  const id: JsonRpcId = isNotification ? null : (r.id ?? null);

  if (r.jsonrpc !== "2.0" || typeof r.method !== "string") {
    if (isNotification) return null;
    return rpcError(id, ERR.INVALID_REQUEST, "invalid JSON-RPC 2.0 request");
  }

  const params = (r.params && typeof r.params === "object" ? r.params : {}) as Record<
    string,
    unknown
  >;

  switch (r.method) {
    case "initialize": {
      const requested =
        typeof params["protocolVersion"] === "string"
          ? (params["protocolVersion"] as string)
          : DEFAULT_PROTOCOL_VERSION;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : DEFAULT_PROTOCOL_VERSION;
      return success(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      });
    }

    // Lifecycle / control notifications: no response expected.
    case "notifications/initialized":
    case "notifications/cancelled":
    case "notifications/progress":
    case "notifications/roots/list_changed":
      return null;

    case "ping":
      return success(id, {});

    case "tools/list":
      return success(id, { tools: listTools() });

    case "tools/call": {
      const name = typeof params["name"] === "string" ? params["name"] : "";
      const result = callTool(name, params, httpRequest);
      // Per MCP spec, tool-level failures go in the result envelope with
      // `isError: true`, not as a JSON-RPC error.
      return success(id, result ?? {
        isError: true,
        content: [{ type: "text", text: `unknown tool: ${name}` }],
      });
    }

    default:
      if (isNotification) return null;
      return rpcError(id, ERR.METHOD_NOT_FOUND, `unknown method: ${r.method}`);
  }
}

function listTools() {
  return TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

/** The tool's result, or null if there's no tool by that name. */
function callTool(
  name: string,
  params: Record<string, unknown>,
  httpRequest?: Request,
): Record<string, unknown> | null {
  const tool = findTool(name);
  if (!tool) return null;
  const args =
    params["arguments"] && typeof params["arguments"] === "object"
      ? (params["arguments"] as Record<string, unknown>)
      : {};
  try {
    return { content: [{ type: "text", text: tool.handler(args, httpRequest) }] };
  } catch (e) {
    return {
      isError: true,
      content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }],
    };
  }
}

// ── 2026-07-28 ──────────────────────────────────────────────────────────

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function metaOf(req: unknown): Record<string, unknown> | null {
  return asObject(asObject(asObject(req)?.["params"])?.["_meta"]);
}

/**
 * Whether a request uses the 2026-07-28 form: it names a version in `_meta`, or
 * its MCP-Protocol-Version header names one from 2026-07-28 on. Versions are
 * dates, so they compare as strings.
 */
export function isModernRequest(req: unknown, headers: Headers): boolean {
  if (metaOf(req)?.[META_PROTOCOL_VERSION] !== undefined) return true;
  const version = headers.get("Mcp-Protocol-Version") ?? "";
  return /^\d{4}-\d{2}-\d{2}$/.test(version) && version >= MODERN_PROTOCOL_VERSIONS[0];
}

/** An Mcp-Name value, decoded if the client had to send it as `=?base64?…?=`. */
function decodeHeaderValue(value: string): string | null {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value);
  if (!encoded) return value;
  try {
    const bytes = Uint8Array.from(atob(encoded[1]), (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Answers one 2026-07-28 request. `response` is null for a notification. The
 * spec ties some errors to an HTTP status, so that comes back too.
 */
export function handleModernRpc(
  req: unknown,
  httpRequest: Request,
): { status: number; response: JsonRpcResponse | null } {
  const { headers } = httpRequest;
  const r = asObject(req) ?? {};
  const method = r["method"];
  const isNotification = !("id" in r);
  const id: JsonRpcId = typeof r["id"] === "string" || typeof r["id"] === "number" ? r["id"] : null;
  const fail = (status: number, code: number, message: string, data?: unknown) => ({
    status,
    response: rpcError(id, code, message, data),
  });

  if (r["jsonrpc"] !== "2.0" || typeof method !== "string" || (!isNotification && id === null)) {
    return fail(400, ERR.INVALID_REQUEST, "invalid JSON-RPC 2.0 request");
  }
  if (isNotification) return { status: 202, response: null };

  const params = asObject(r["params"]) ?? {};
  const meta = metaOf(r) ?? {};
  const version = meta[META_PROTOCOL_VERSION];
  if (typeof version !== "string") {
    return fail(400, ERR.INVALID_PARAMS, `params._meta must include ${META_PROTOCOL_VERSION}`);
  }

  // The headers repeat what's in the body so that a proxy can act on them. If the
  // two could differ, a proxy might approve one request while we run another.
  const mismatch = (header: string) =>
    fail(400, ERR.HEADER_MISMATCH, `the ${header} header is missing or doesn't match the request body`);
  if (headers.get("Mcp-Protocol-Version") !== version) return mismatch("MCP-Protocol-Version");
  if (!MODERN_PROTOCOL_VERSIONS.includes(version)) {
    return fail(400, ERR.UNSUPPORTED_PROTOCOL_VERSION, "unsupported protocol version", {
      supported: MODERN_PROTOCOL_VERSIONS,
      requested: version,
    });
  }
  if (headers.get("Mcp-Method") !== method) return mismatch("Mcp-Method");
  if (!asObject(meta[META_CLIENT_CAPABILITIES])) {
    return fail(400, ERR.INVALID_PARAMS, `params._meta must include ${META_CLIENT_CAPABILITIES}`);
  }

  const complete = (result: Record<string, unknown>) => ({
    status: 200,
    response: success(id, {
      resultType: "complete",
      ...result,
      _meta: { [META_SERVER_INFO]: SERVER_INFO },
    }),
  });
  const cacheable = { ttlMs: LIST_TTL_MS, cacheScope: "public" };

  switch (method) {
    case "server/discover":
      return complete({
        supportedVersions: MODERN_PROTOCOL_VERSIONS,
        capabilities: { tools: { listChanged: false } },
        instructions: SERVER_INSTRUCTIONS,
        ...cacheable,
      });

    case "tools/list":
      return complete({ tools: listTools(), ...cacheable });

    case "tools/call": {
      const name = params["name"];
      if (typeof name !== "string") {
        return fail(200, ERR.INVALID_PARAMS, "tools/call needs params.name");
      }
      const header = headers.get("Mcp-Name");
      if (header === null || decodeHeaderValue(header) !== name) return mismatch("Mcp-Name");
      const result = callTool(name, params, httpRequest);
      return result ? complete(result) : fail(200, ERR.INVALID_PARAMS, `unknown tool: ${name}`);
    }

    // Everything else, including `initialize` and `ping`, which this version dropped.
    default:
      return fail(404, ERR.METHOD_NOT_FOUND, `unknown method: ${method}`);
  }
}
