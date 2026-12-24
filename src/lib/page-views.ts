import { env } from "cloudflare:workers";

import { loadDailyReport, type DailyReport } from "./daily-totals";
import { cfFields, classifyUserAgent, visitorHash } from "./visitor";

// First-party page views (D1 ANALYTICS_DB, schema in
// migrations/0003_page_views.sql), sent by the beacon in SiteAnalytics.astro.
// Replaces Google Analytics: no cookies, no raw IPs. Every query binds its
// values; nothing from the request is interpolated into SQL.

export interface PageViewInput {
  path: string;
  /** Host of document.referrer, or "" when there's none. */
  referrer: string;
}

const PATH_PATTERN = /^\/[A-Za-z0-9\-._~/%]{0,299}$/;
const HOST_PATTERN = /^[a-z0-9.-]{1,253}$/i;

export function parsePageView(raw: unknown): PageViewInput | null {
  if (!raw || typeof raw !== "object") return null;
  const b = raw as Record<string, unknown>;
  if (typeof b.path !== "string" || !PATH_PATTERN.test(b.path)) return null;
  // Our own tools and endpoints aren't audience traffic.
  if (b.path.startsWith("/admin") || b.path.startsWith("/api/")) return null;
  const referrer = typeof b.referrer === "string" ? b.referrer.toLowerCase() : "";
  return { path: b.path, referrer: HOST_PATTERN.test(referrer) ? referrer : "" };
}

function db(): D1Database {
  const handle = env.ANALYTICS_DB;
  if (!handle) throw new Error("ANALYTICS_DB binding is not configured");
  return handle;
}

export async function recordPageView(
  view: PageViewInput,
  ctx: { envName: string; host: string; ip: string; ua: string; cf: IncomingRequestCfProperties | undefined },
): Promise<void> {
  const ts = new Date().toISOString();
  const day = ts.slice(0, 10);
  const ua = classifyUserAgent(ctx.ua);
  const geo = cfFields(ctx.cf);
  const internal = view.referrer === ctx.host.toLowerCase();
  const visitor = await visitorHash(db(), "analytics_salts", day, ctx.ip, ctx.ua);
  await db()
    .prepare(
      `INSERT INTO page_views
         (ts, day, env, path, visitor, entry, referrer,
          country, region, city, asn, as_org, device, browser, os)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      ts,
      day,
      ctx.envName,
      view.path,
      visitor,
      internal ? 0 : 1,
      internal || !view.referrer ? null : view.referrer,
      geo.country,
      geo.region,
      geo.city,
      geo.asn,
      geo.asOrg,
      ua.device,
      ua.browser,
      ua.os,
    )
    .run();
}

// ── Report (/admin/traffic) ─────────────────────────────────────────────

export interface CountRow {
  key: string;
  views: number;
  visitors: number;
}

export interface VisitorSummary {
  days: number;
  pageViews: number;
  /** Page views that arrived from outside the site (an entrance). */
  visits: number;
  /** Sum of each day's distinct visitors; a returning visitor counts once per day. */
  dailyVisitors: number;
  daily: { day: string; views: number; visitors: number; visits: number }[];
  topPages: CountRow[];
  referrers: CountRow[];
  countries: CountRow[];
  networks: CountRow[];
  devices: CountRow[];
}

const REPORT: DailyReport = {
  name: "views",
  table: "page_views",
  extra: "entry",
  lists: {
    path: { column: "path", limit: 25 },
    referrer: { column: "referrer", where: "g.referrer IS NOT NULL", limit: 20 },
    country: { column: "country", limit: 20 },
    network: { column: "as_org", limit: 30 },
    device: { column: "device", limit: 5 },
  },
};

/** The last `days` UTC days, today included (today is partial). */
export async function loadVisitorSummary(envName: string, days: number): Promise<VisitorSummary> {
  const { daily, lists } = await loadDailyReport(db(), REPORT, envName, days);
  const rows = (list: string): CountRow[] =>
    lists[list].map((r) => ({ key: r.key, views: r.n, visitors: r.people }));
  // Visitors are counted per day, so the window's totals are the days added up.
  const sum = (key: "n" | "people" | "extra") => daily.reduce((total, d) => total + d[key], 0);

  return {
    days,
    pageViews: sum("n"),
    visits: sum("extra"),
    dailyVisitors: sum("people"),
    daily: daily.map((d) => ({ day: d.key, views: d.n, visitors: d.people, visits: d.extra })),
    topPages: rows("path"),
    referrers: rows("referrer"),
    countries: rows("country"),
    networks: rows("network"),
    devices: rows("device"),
  };
}
