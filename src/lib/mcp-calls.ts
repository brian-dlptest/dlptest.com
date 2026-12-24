import { env } from "cloudflare:workers";

import { TOOLS } from "./mcp/tools";
import { cfFields, visitorHash } from "./visitor";

// Which MCP tools get called (D1 ANALYTICS_DB, schema in migrations/0004_mcp_calls.sql).
// One row per JSON-RPC request; notifications aren't recorded. Same model as page
// views: no raw IP, and a visitor hash that resets every UTC day.
//
// Nothing a caller sends is stored except the method (only if it's a name from the
// MCP spec), the tool name (only if it's one of ours) and the client name from
// `initialize`. Arguments, results and error text never leave the request. Every
// query binds its values.

// Every request method in the MCP spec (2025-06-18, plus tasks/* from 2025-11-25),
// whether or not this server answers it. The server answers initialize, ping,
// tools/list and tools/call; the rest get "method not found", and recording them by
// name shows which ones clients want. The server-to-client ones (sampling, roots,
// elicitation) are here because a confused client can still send them. Any other
// string is stored as "other", and a request that isn't valid JSON-RPC (no method,
// or jsonrpc isn't "2.0") as "(invalid)". Rows recorded before this list existed
// stored both of those, and every unsupported method, as "other".
const METHODS = new Set([
  "initialize",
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
  if (method === "initialize" && params.clientInfo && typeof params.clientInfo === "object") {
    const name = (params.clientInfo as Record<string, unknown>).name;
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
  /** initialize requests: a client connecting (most clients do this once per session). */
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

/**
 * The last `days` UTC days, today included (today is partial).
 *
 * One pass over the table: `g` collapses the window to one row per caller, day and
 * combination of fields (667k rows became 20k in Dec 2026), and every list is built
 * from that. Separate queries each rescanned the window, which was enough to trip
 * D1's "overloaded" limit and block the writes that record calls and page views.
 */
export async function loadMcpSummary(envName: string, days: number): Promise<McpSummary> {
  const since = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const top = (col: "method" | "tool" | "client" | "agent" | "as_org" | "country", limit = 20, extra = "1") =>
    `(SELECT json_group_array(json_object('key', key, 'calls', calls, 'callers', callers, 'errors', errors))
        FROM (SELECT COALESCE(${col}, '(unknown)') AS key, SUM(n) AS calls,
                     COUNT(DISTINCT day || visitor) AS callers, SUM(failed) AS errors
                FROM g WHERE ${extra} GROUP BY key ORDER BY calls DESC LIMIT ${limit}))`;

  const row = await db()
    .prepare(
      `WITH g AS MATERIALIZED (
         SELECT day, visitor, method, tool, client, agent, as_org, country,
                COUNT(*) AS n, SUM(ok = 0) AS failed
           FROM mcp_calls WHERE env = ?1 AND day >= ?2
          GROUP BY day, visitor, method, tool, client, agent, as_org, country)
       SELECT
         (SELECT json_group_array(json_object('day', day, 'toolCalls', toolCalls, 'toolErrors', toolErrors,
                                              'connections', connections, 'callers', callers))
            FROM (SELECT day,
                         SUM(CASE WHEN method = 'tools/call' THEN n ELSE 0 END) AS toolCalls,
                         SUM(CASE WHEN method = 'tools/call' THEN failed ELSE 0 END) AS toolErrors,
                         SUM(CASE WHEN method = 'initialize' THEN n ELSE 0 END) AS connections,
                         COUNT(DISTINCT visitor) AS callers
                    FROM g GROUP BY day ORDER BY day)) AS daily,
         ${top("tool", 40, "method = 'tools/call'")} AS tools,
         ${top("method", 30)} AS methods,
         ${top("client", 20, "method = 'initialize'")} AS clients,
         ${top("agent")} AS agents,
         ${top("as_org")} AS networks,
         ${top("country")} AS countries`,
    )
    .bind(envName, since)
    .first<Record<string, string>>();

  const list = <T,>(name: string) => JSON.parse(row?.[name] ?? "[]") as T[];
  const daily = list<McpSummary["daily"][number] & { toolErrors: number; connections: number }>("daily");
  // Callers are counted per day, so the window's totals are the days added up.
  const sum = (key: "toolCalls" | "toolErrors" | "connections" | "callers") =>
    daily.reduce((total, d) => total + d[key], 0);

  return {
    days,
    toolCalls: sum("toolCalls"),
    toolErrors: sum("toolErrors"),
    connections: sum("connections"),
    dailyCallers: sum("callers"),
    daily,
    tools: list("tools"),
    methods: list("methods"),
    clients: list("clients"),
    agents: list("agents"),
    networks: list("networks"),
    countries: list("countries"),
  };
}
