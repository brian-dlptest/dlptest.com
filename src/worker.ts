import { handle } from "@astrojs/cloudflare/handler";

import { withMcpSlash } from "./lib/mcp/path";

// The Worker's entry point (`entrypoint` in cloudflare.config.ts). It's the adapter's own
// entry plus one step that has to happen before Astro sees the request: Astro's
// trailing-slash redirect runs ahead of middleware, so it can't be skipped there.
export default {
  fetch: (request, env, ctx) => handle(withMcpSlash(request), env, ctx),
} satisfies ExportedHandler<Env>;
