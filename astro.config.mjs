// @ts-check
import { defineConfig } from "astro/config";
import cloudflare from "@astrojs/cloudflare";
import sitemap from "@astrojs/sitemap";
import rehypeExternalLinks from "rehype-external-links";
import { rehypeSafeLinks } from "./src/lib/rehype-safe-links.mjs";
import { readFileSync, readdirSync } from "node:fs";

/**
 * Map content permalinks (/<slug>/) to their last-modified date so the sitemap
 * can carry <lastmod> — it speeds recrawl of updated posts. Reads frontmatter
 * directly because astro:content isn't available in the config file; only the
 * `slug`/`pubDate`/`updatedDate` keys are needed, so a line-match is enough.
 */
function contentLastmods() {
  /** @type {Map<string, Date>} */
  const map = new Map();
  for (const dir of ["./src/content/news", "./src/content/guides"]) {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".md")) continue;
      const fm = readFileSync(`${dir}/${file}`, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (!fm) continue;
      const get = (/** @type {string} */ key) =>
        fm[1].match(new RegExp(`^${key}:\\s*["']?([^"'\\r\\n]+)["']?\\s*$`, "m"))?.[1];
      const slug = get("slug");
      const date = new Date(get("updatedDate") ?? get("pubDate") ?? "");
      if (slug && !Number.isNaN(date.getTime())) map.set(`/${slug}/`, date);
    }
  }
  return map;
}

const lastmods = contentLastmods();

// Astro on Cloudflare Workers. On-demand rendering enabled (output: "server")
// because we need:
//  - POST endpoints (/api/http-post, /api/contact) that accept-and-discard
//  - Middleware-based X-Robots-Tag for staging
//  - R2-backed file downloads (large DLP test files)
//
// Pre-render the static content pages explicitly via `export const prerender = true`
// in each .astro file; only the API routes and middleware-driven paths stay dynamic.
export default defineConfig({
  site: "https://dlptest.com",
  output: "server",
  integrations: [
    sitemap({
      // Filter out pages we don't want crawlers to land on. /admin/ is behind
      // Cloudflare Access, so listing it only wastes crawl. The Classification
      // Test stub is intentionally noindex on production until the real page
      // ships; the legal pages are reachable from the footer but don't need
      // to compete in search results.
      filter: (page) =>
        !page.includes("/admin/") &&
        !page.includes("/inspect-data") &&
        !page.includes("/privacy-policy") &&
        !page.includes("/terms-and-conditions"),
      serialize: (item) => {
        const lastmod = lastmods.get(new URL(item.url).pathname);
        if (lastmod) item.lastmod = lastmod.toISOString();
        return item;
      },
    }),
  ],
  markdown: {
    rehypePlugins: [
      rehypeSafeLinks,
      [rehypeExternalLinks, { target: "_blank", rel: ["noopener", "noreferrer"] }],
    ],
  },
  adapter: cloudflare({
    // Use directory output so Wrangler can wire static assets + Worker entry.
    imageService: "passthrough",
  }),
  // Trailing-slash policy must match the legacy WordPress URLs (which use trailing slashes
  // for content pages, e.g. /sample-data/, /ftp-test/). Keep trailing slashes consistent.
  trailingSlash: "always",
  security: {
    // Astro 6 enables cross-origin POST protection by default. We deliberately
    // disable it: /api/http-post is the entire reason this site exists — DLP
    // tools, scripts, and ad-hoc curl invocations need to POST arbitrary data
    // here and receive a 200. Per-route honeypots / Turnstile / rate-limiting
    // are handled in the individual API handlers.
    checkOrigin: false,
  },
});
