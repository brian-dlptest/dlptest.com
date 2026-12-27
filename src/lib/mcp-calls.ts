import { env } from "cloudflare:workers";

import { loadDailyReport, type DailyReport } from "./daily-totals";
import { TOOLS } from "./mcp/tools";
import { cfFields, visitorHash } from "./visitor";

// Which MCP tools get called (D1 ANALYTICS_DB, schema in migrations/0004_mcp_calls.sql).
// One row per JSON-RPC request; notifications aren't recorded. Same model as page
// views: no raw IP, and a visitor hash that resets every UTC day.
//
// Nothing a caller sends is stored except the method (only if it's a name from the
// MCP spec), the tool name (only if it's one of ours) and the client name from
// `initialize` or `server/discover`. Arguments, results and error text never leave the request. Every
// query binds its values.

// Every request method in the MCP spec (2025-06-18 to 2026-07-28, plus its tasks
// extension), whether or not this server answers it. The server answers initialize,
// ping, server/discover, tools/list and tools/call; the rest get "method not found", and recording them by
// name shows which ones clients want. The server-to-client ones (sampling, roots,
// elicitation) are here because a confused client can still send them. Any other
// string is stored as "other", and a request that isn't valid JSON-RPC (no method,
// or jsonrpc isn't "2.0") as "(invalid)". Rows recorded before this list existed
// stored both of those, and every unsupported method, as "other", and
// server/discover was "other" until the server supported it.
const METHODS = new Set([
  "initialize",
  "server/discover",
  "ping",
  "tools/list",
  "tools/call",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "resources/subscribe",
  "resources/unsubscribe",
  "prompts/list",
  "prompts/get",
  "completion/complete",
  "logging/setLevel",
  "tasks/get",
  "tasks/result",
  "tasks/list",
  "tasks/cancel",
  "tasks/update",
  "subscriptions/listen",
  "sampling/createMessage",
  "roots/list",
  "elicitation/create",
]);
const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

export interface McpCall {
  method: string;
  tool: string | null;
  ok: boolean;
  client: string | null;
}

/**
 * The row for one request and the response it got, or null for a notification
 * (no id, no response), which isn't recorded.
 */
export function describeCall(request: unknown, response: unknown): McpCall | null {
  if (response === null || response === undefined) return null;
  const req = request && typeof request === "object" && !Array.isArray(request)
    ? (request as Record<string, unknown>)
    : {};
  const params = req.params && typeof req.params === "object" ? (req.params as Record<string, unknown>) : {};
  const method =
    req.jsonrpc !== "2.0" || typeof req.method !== "string"
      ? "(invalid)"
      : METHODS.has(req.method)
        ? req.method
        : "other";

  let tool: string | null = null;
  if (method === "tools/call") {
    tool = typeof params.name === "string" && TOOL_NAMES.has(params.name) ? params.name : "(unknown)";
  }

  let client: string | null = null;
  const meta = params._meta && typeof params._meta === "object" ? (params._meta as Record<string, unknown>) : {};
  const info =
    method === "initialize"
      ? params.clientInfo
      : method === "server/discover"
        ? meta["io.modelcontextprotocol/clientInfo"]
        : null;
  if (info && typeof info === "object") {
    const name = (info as Record<string, unknown>).name;
    if (typeof name === "string") client = /^[\w .@()/+-]{1,60}$/.test(name) ? name : "(other)";
  }

  const res = response as Record<string, unknown>;
  const result = res.result && typeof res.result === "object" ? (res.result as Record<string, unknown>) : null;
  const ok = !("error" in res) && result?.isError !== true;

  return { method, tool, ok, client };
}

/**
 * The first product in a User-Agent, without its version: "claude-user/1.0 (…)"
 * gives "claude-user". Browsers all start "Mozilla/5.0", so they read "browser".
 */
export function agentOf(ua: string): string | null {
  const m = /^([A-Za-z0-9._-]{1,40})/.exec(ua.trim());
  if (!m) return null;
  return m[1] === "Mozilla" ? "browser" : m[1];
}

function db(): D1Database {
  const handle = env.ANALYTICS_DB;
  if (!handle) throw new Error("ANALYTICS_DB binding is not configured");
  return handle;
}

export async function recordMcpCalls(
  calls: McpCall[],
  ctx: { envName: string; ip: string; ua: string; cf: IncomingRequestCfProperties | undefined },
): Promise<void> {
  if (calls.length === 0) return;
  const ts = new Date().toISOString();
  const day = ts.slice(0, 10);
  const geo = cfFields(ctx.cf);
  const agent = agentOf(ctx.ua);
  const visitor = await visitorHash(db(), "analytics_salts", day, ctx.ip, ctx.ua);
  const insert = db().prepare(
    `INSERT INTO mcp_calls
       (ts, day, env, method, tool, ok, client, agent, visitor, country, asn, as_org)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  await db().batch(
    calls.map((c) =>
      insert.bind(ts, day, ctx.envName, c.method, c.tool, c.ok ? 1 : 0, c.client, agent, visitor, geo.country, geo.asn, geo.asOrg),
    ),
  );
}

// ── Report (/admin/traffic) ─────────────────────────────────────────────

export interface McpCountRow {
  key: string;
  calls: number;
  callers: number;
  errors: number;
}

export interface McpSummary {
  days: number;
  /** tools/call requests. */
  toolCalls: number;
  toolErrors: number;
  /** A client connecting: initialize, or server/discover from MCP 2026-07-28 clients. */
  connections: number;
  /** Sum of each day's distinct callers, across every method. */
  dailyCallers: number;
  daily: { day: string; toolCalls: number; callers: number }[];
  tools: McpCountRow[];
  /** Every request by method, unsupported ones included. */
  methods: McpCountRow[];
  clients: McpCountRow[];
  agents: McpCountRow[];
  networks: McpCountRow[];
  countries: McpCountRow[];
}

const REPORT: DailyReport = {
  name: "mcp",
  table: "mcp_calls",
  extra: "ok = 0",
  lists: {
    tool: { column: "tool", where: "g.method = 'tools/call'", limit: 40 },
    method: { column: "method", limit: 30 },
    client: { column: "client", where: "g.method IN ('initialize', 'server/discover')", limit: 20 },
    agent: { column: "agent", limit: 20 },
    network: { column: "as_org", limit: 20 },
    country: { column: "country", limit: 20 },
  },
};

/** The last `days` UTC days, today included (today is partial). */
export async function loadMcpSummary(envName: string, days: number): Promise<McpSummary> {
  const { daily, perDay, lists } = await loadDailyReport(db(), REPORT, envName, days, ["method"]);
  const rows = (list: string): McpCountRow[] =>
    lists[list].map((r) => ({ key: r.key, calls: r.n, callers: r.people, errors: r.extra }));
  const toolCallsOn = new Map(perDay.filter((r) => r.key === "tools/call").map((r) => [r.day, r.n]));
  const total = (method: string) => lists.method.find((r) => r.key === method);

  return {
    days,
    toolCalls: total("tools/call")?.n ?? 0,
    toolErrors: total("tools/call")?.extra ?? 0,
    connections: (total("initialize")?.n ?? 0) + (total("server/discover")?.n ?? 0),
    // Callers are counted per day, so the window's total is the days added up.
    dailyCallers: daily.reduce((sum, d) => sum + d.people, 0),
    daily: daily.map((d) => ({ day: d.key, toolCalls: toolCallsOn.get(d.key) ?? 0, callers: d.people })),
    tools: rows("tool"),
    methods: rows("method"),
    clients: rows("client"),
    agents: rows("agent"),
    networks: rows("network"),
    countries: rows("country"),
  };
}
