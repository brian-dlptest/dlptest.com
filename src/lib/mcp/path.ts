/**
 * Answers /api/mcp the same as /api/mcp/.
 *
 * The site uses trailing slashes everywhere, so Astro redirects /api/mcp with a
 * 308. Claude drops the slash from the URL people give it, and its "Add custom
 * connector" check doesn't follow redirects, so it said there was no MCP server.
 */
export function withMcpSlash(request: Request): Request {
  const url = new URL(request.url);
  if (url.pathname !== "/api/mcp") return request;
  url.pathname = "/api/mcp/";
  return new Request(url, request);
}
