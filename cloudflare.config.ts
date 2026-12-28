import { bindings, defineConfig } from "cf/config";

/**
 * Cloudflare Workers config for both sites. The mode picks the site:
 *
 *   npm run build           production  → dlptest-com-prod     → dlptest.com
 *   npm run build:staging   staging     → dlptest-com-staging  → staging.dlptest.com
 *
 * CLOUDFLARE_ENV does nothing here. A build that sets it and leaves out
 * `--mode staging` is a production build. Always name the mode when deploying a
 * prebuilt site: `cf deploy --prebuilt --mode staging` stops if the build was
 * made for production.
 *
 * Custom domains (dlptest.com, www, staging) are set in the Cloudflare dashboard.
 * Secrets are set per Worker and aren't listed here. See .env.example.
 */
export default defineConfig(({ mode }) => {
  // `development` is `astro dev`. Commands that don't build leave the mode unset.
  // Anything else is a typo, and it must not fall through to production.
  if (mode && !["production", "staging", "development"].includes(mode)) {
    throw new Error(`Unknown mode "${mode}". Use "production" or "staging".`);
  }
  const staging = mode === "staging";

  return {
    worker: {
      // These must match the Workers already in Cloudflare.
      name: staging ? "dlptest-com-staging" : "dlptest-com-prod",
      // Our own entry, which wraps the adapter's. See the note in that file.
      entrypoint: "./src/worker.ts",
      // The oldest date @astrojs/cloudflare 15 supports. Node.js APIs are on by
      // default from here, so there's no nodejs_compat flag.
      compatibilityDate: "2026-08-04",
      // Serve the site only on its own domains. The <name>.workers.dev address is
      // outside the dlptest.com zone, so requests there skip the zone's rate
      // limits and WAF rules.
      workersDev: false,
      previewUrls: false,
      observability: { enabled: true },
      env: {
        ENVIRONMENT: bindings.text(staging ? "staging" : "production"),
        // Shared mailbox we send AS (also the Graph sendMail user id).
        CONTACT_FROM_EMAIL: bindings.text("contact@dlptest.com"),
        // Inbox that receives submissions; submitter is set as Reply-To.
        CONTACT_TO_EMAIL: bindings.text("brian@dlptest.com"),
        // Cloudflare Turnstile site key for the feedback and contact forms. One
        // widget covers both sites. Public by design (rendered into the page);
        // baked into prerendered pages at build time. The matching secret is
        // CF_TURNSTILE_SECRET_KEY.
        CF_TURNSTILE_SITE_KEY: bindings.text("0x4AAAAAADgkyesHv85sOwDD"),
        // dlptest.com Cloudflare zone tag, for the /admin/traffic dashboard.
        // staging.dlptest.com is in the same zone, so both sites report on all of
        // it. Zone IDs aren't secret; the matching API token (Zone → Analytics →
        // Read) is the secret CF_ANALYTICS_TOKEN.
        CF_ZONE_ID: bindings.text("484b917cb842cc9aacdca4269dd20321"),

        // Both sites share the bucket and databases below.

        // R2 bucket holding the legacy DLP test downloads (sample-data.csv,
        // 1-MB-Test.xlsx, 334-MB-Test-CSV.csv, etc). Populated by
        // `./scripts/upload-r2.sh`; consumed via env.DOWNLOADS in
        // src/lib/downloads.ts.
        DOWNLOADS: bindings.r2({ name: "dlptest-downloads" }),
        // News Review Queue (migrations/0001_news_candidates.sql). Shared so
        // there's a single queue; split out a staging database later if staging
        // testing starts polluting the real one.
        NEWS_DB: bindings.d1({
          name: "dlptest-news",
          id: "da42b130-710b-4023-99b9-b01070a3a675",
        }),
        // Sponsor ad impressions + clicks (migrations/0002_sponsor_events.sql).
        // Rows carry an `env` column.
        SPONSOR_DB: bindings.d1({
          name: "dlptest-sponsor",
          id: "1ae4de9b-6f3d-4180-b9f4-4e32de67055a",
        }),
        // First-party page views (migrations/0003_page_views.sql) and MCP calls.
        // Rows carry an `env` column.
        ANALYTICS_DB: bindings.d1({
          name: "dlptest-analytics",
          id: "ef94b38a-1db5-4e09-a81d-6d0a5a3f57e4",
        }),
      },
    },
  };
});
