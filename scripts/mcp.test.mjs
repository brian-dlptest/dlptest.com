/**
 * Tests the MCP endpoint (src/pages/api/mcp.ts) for both forms of MCP it speaks:
 * 2025-06-18 and earlier, and 2026-07-28.
 *
 * Newer clients try 2026-07-28 first and stay on it once it answers, so a mistake
 * there breaks clients that used to fall back to the older form. The expected
 * status and error codes for the 2026-07-28 cases were recorded from the official
 * server library (@modelcontextprotocol/server 2.6).
 *
 * Runs the real route through Node's type stripping, with hooks that resolve the
 * "@/" alias and stand in for the Workers runtime. What it would write to D1 is
 * captured, to check how each call is logged.
 */
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = new URL("../src/", import.meta.url);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") {
      return { url: "data:text/javascript,export const env = globalThis.testEnv;", shortCircuit: true };
    }
    const local = specifier.startsWith("@/")
      ? new URL(specifier.slice(2), SRC)
      : specifier.startsWith(".") && context.parentURL?.startsWith(SRC.href)
        ? new URL(specifier, context.parentURL)
        : null;
    if (local && existsSync(fileURLToPath(local) + ".ts")) return next(local.href + ".ts", context);
    return next(specifier, context);
  },
});

const logged = [];
const statement = (sql) => ({
  bind: (...values) => ({ sql, values, first: async () => ({ salt: "test" }), run: async () => ({}) }),
});
globalThis.testEnv = {
  ENVIRONMENT: "staging",
  ANALYTICS_DB: {
    prepare: statement,
    batch: async (statements) => {
      for (const s of statements) {
        if (!s.sql.includes("INTO mcp_calls")) continue;
        const [, , , method, tool, ok, client] = s.values;
        logged.push({ method, tool, ok, client });
      }
      return [];
    },
  },
};
const { POST, OPTIONS } = await import("../src/pages/api/mcp.ts");
const { withMcpSlash } = await import("../src/lib/mcp/path.ts");

let fail = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}`);
  if (!ok) {
    if (detail) console.log(`      ${detail}`);
    fail++;
  }
}

async function send(body, headers = {}) {
  const waiting = [];
  logged.length = 0;
  const res = await POST({
    request: new Request("https://staging.dlptest.com/api/mcp/", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "mcp-test/1.0", ...headers },
      body: JSON.stringify(body),
    }),
    clientAddress: "192.0.2.1",
    locals: { cfContext: { waitUntil: (p) => waiting.push(p) } },
  });
  await Promise.all(waiting);
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, log: [...logged] };
}

const V = "2026-07-28";
const KEY = "io.modelcontextprotocol/";
const TOOL = "echo_sensitive_data";
const meta = (over = {}) => ({
  [KEY + "protocolVersion"]: V,
  [KEY + "clientInfo"]: { name: "mcp-test", version: "1.0" },
  [KEY + "clientCapabilities"]: {},
  ...over,
});
const request = (method, params = {}, _meta = meta()) => ({
  jsonrpc: "2.0",
  id: 1,
  method,
  params: { ...params, ...(_meta && { _meta }) },
});
const headers = (method, name, version = V) => ({
  "MCP-Protocol-Version": version,
  "Mcp-Method": method,
  ...(name && { "Mcp-Name": name }),
});
const call = { name: TOOL, arguments: { payload: "SSN 123-45-6789" } };
const base64 = (s) => `=?base64?${Buffer.from(s).toString("base64")}?=`;

// ── 2026-07-28 ──
const discover = await send(request("server/discover"), headers("server/discover"));
const found = discover.json?.result;
check(
  "server/discover returns the version, capabilities, server name and cache hints",
  discover.status === 200 &&
    found?.resultType === "complete" &&
    found.supportedVersions.join() === V &&
    typeof found.capabilities.tools === "object" &&
    found._meta[KEY + "serverInfo"].name === "dlptest-mcp" &&
    found.ttlMs > 0 &&
    found.cacheScope === "public",
  JSON.stringify(discover.json),
);
check(
  "server/discover is logged by name, with the client's name",
  JSON.stringify(discover.log) === JSON.stringify([{ method: "server/discover", tool: null, ok: 1, client: "mcp-test" }]),
  JSON.stringify(discover.log),
);

const list = await send(request("tools/list"), headers("tools/list"));
check("tools/list works with no handshake", list.status === 200 && list.json.result.tools.length > 0 && list.json.result.ttlMs > 0);

const called = await send(request("tools/call", call), headers("tools/call", TOOL));
check(
  "tools/call runs the tool",
  called.status === 200 && called.json.result.resultType === "complete" && called.json.result.content[0].text.includes("123-45-6789"),
  JSON.stringify(called.json),
);
check("tools/call is logged with the tool's name", called.log[0]?.tool === TOOL && called.log[0].ok === 1, JSON.stringify(called.log));

const without = (key) => {
  const m = meta();
  delete m[KEY + key];
  return m;
};
const cases = [
  ["an encoded Mcp-Name is decoded before comparing", request("tools/call", call), headers("tools/call", base64(TOOL)), 200, null],
  ["a badly encoded Mcp-Name is refused", request("tools/call", call), headers("tools/call", "=?base64?%?="), 400, -32020],
  ["a missing Mcp-Name is refused", request("tools/call", call), headers("tools/call"), 400, -32020],
  ["a different Mcp-Name is refused", request("tools/call", call), headers("tools/call", "probe_request"), 400, -32020],
  ["a different Mcp-Method is refused", request("tools/call", call), headers("tools/list", TOOL), 400, -32020],
  ["a missing Mcp-Method is refused", request("tools/list"), { "MCP-Protocol-Version": V }, 400, -32020],
  ["a missing version header is refused", request("tools/list"), { "Mcp-Method": "tools/list" }, 400, -32020],
  ["an older version header on a 2026-07-28 body is refused", request("tools/list"), headers("tools/list", null, "2025-06-18"), 400, -32020],
  ["missing client capabilities are refused", request("tools/list", {}, without("clientCapabilities")), headers("tools/list"), 400, -32602],
  ["a missing version in _meta is refused", request("tools/list", {}, without("protocolVersion")), headers("tools/list"), 400, -32602],
  ["missing _meta is refused", request("tools/list", {}, null), headers("tools/list"), 400, -32602],
  ["an unknown tool is an error", request("tools/call", { name: "nope" }), headers("tools/call", "nope"), 200, -32602],
  ["a call with no tool name is an error", request("tools/call"), headers("tools/call"), 200, -32602],
  ["ping was removed", request("ping"), headers("ping"), 404, -32601],
  ["initialize was removed", request("initialize"), headers("initialize"), 404, -32601],
  ["an unsupported method is a 404", request("resources/list"), headers("resources/list"), 404, -32601],
  ["a batch is refused", [request("tools/list"), request("tools/list")], headers("tools/list"), 400, -32600],
];
for (const [name, body, h, status, code] of cases) {
  const r = await send(body, h);
  check(name, r.status === status && (r.json?.error?.code ?? null) === code, `got ${r.status} ${JSON.stringify(r.json?.error)}`);
}

const future = await send(request("tools/list", {}, meta({ [KEY + "protocolVersion"]: "2099-01-01" })), headers("tools/list", null, "2099-01-01"));
check(
  "a version we don't support is refused, with the ones we do",
  future.status === 400 && future.json.error.code === -32022 && future.json.error.data.supported.join() === V && future.json.error.data.requested === "2099-01-01",
  JSON.stringify(future.json),
);
const cancelled = await send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { _meta: meta() } }, headers("notifications/cancelled"));
check("a notification gets 202 and isn't logged", cancelled.status === 202 && cancelled.json === null && cancelled.log.length === 0);

// ── 2025-06-18 and earlier: answered as before ──
const old = (method, params) => ({ jsonrpc: "2.0", id: 1, method, ...(params && { params }) });
for (const [asked, answered] of [["2025-06-18", "2025-06-18"], ["2025-03-26", "2025-03-26"], [V, "2025-06-18"]]) {
  const r = await send(old("initialize", { protocolVersion: asked, capabilities: {}, clientInfo: { name: "old", version: "1" } }));
  check(`initialize asking for ${asked} gets ${answered}`, r.status === 200 && r.json.result.protocolVersion === answered && r.log[0]?.client === "old");
}
const oldList = await send(old("tools/list"), { "MCP-Protocol-Version": "2025-06-18" });
check("older tools/list has the same tools and none of the new fields", Object.keys(oldList.json.result).join() === "tools" && oldList.json.result.tools.length === list.json.result.tools.length);
const oldCall = await send(old("tools/call", call));
check("older tools/call works with no MCP headers", Object.keys(oldCall.json.result).join() === "content");
const oldUnknownTool = await send(old("tools/call", { name: "nope" }));
check("older unknown tool is still a result with isError", oldUnknownTool.status === 200 && oldUnknownTool.json.result.isError === true);
const oldUnknown = await send(old("foo/bar"));
check("older unknown method is still HTTP 200", oldUnknown.status === 200 && oldUnknown.json.error.code === -32601 && oldUnknown.log[0]?.method === "other");
const oldBatch = await send([old("ping"), old("tools/list")]);
check("older batches still work", oldBatch.status === 200 && oldBatch.json.length === 2 && oldBatch.log.length === 2);

const allowed = (await OPTIONS()).headers.get("Access-Control-Allow-Headers") ?? "";
check("browser clients may send the new headers", /Mcp-Method/.test(allowed) && /Mcp-Name/.test(allowed));

// ── /api/mcp without the trailing slash: Claude sends this and won't follow a redirect ──
const noSlash = withMcpSlash(
  new Request("https://mcp.dlptest.com/api/mcp?a=1", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Mcp-Method": "ping" },
    body: '{"id":1}',
  }),
);
check(
  "/api/mcp is served as /api/mcp/ with its method, headers, query and body",
  noSlash.url === "https://mcp.dlptest.com/api/mcp/?a=1" &&
    noSlash.method === "POST" &&
    noSlash.headers.get("Mcp-Method") === "ping" &&
    (await noSlash.text()) === '{"id":1}',
);
for (const path of ["/api/mcp/", "/api/mcpx", "/mcp", "/sample-data"]) {
  const request = new Request(`https://dlptest.com${path}`);
  check(`${path} is left alone`, withMcpSlash(request) === request);
}

if (fail) {
  console.error(`\n${fail} check(s) failed`);
  process.exit(1);
}
console.log("\nAll MCP checks passed.");
