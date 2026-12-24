import { env } from "cloudflare:workers";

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

/**
 * The last `days` UTC days, today included (today is partial).
 *
 * One pass over the table, for the same reason as loadMcpSummary: `g` is one row per
 * visitor, day, page and referrer, `v` one per visitor and day, and every list is
 * built from those instead of rescanning the window.
 */
export async function loadVisitorSummary(envName: string, days: number): Promise<VisitorSummary> {
  const since = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const top = (
    from: "g" | "v",
    col: "path" | "referrer" | "country" | "as_org" | "device",
    limit: number,
    extra = "1",
  ) =>
    `(SELECT json_group_array(json_object('key', key, 'views', views, 'visitors', visitors))
        FROM (SELECT COALESCE(${col}, '(unknown)') AS key, SUM(n) AS views,
                     COUNT(DISTINCT day || visitor) AS visitors
                FROM ${from} WHERE ${extra}
               GROUP BY key ORDER BY visitors DESC, views DESC LIMIT ${limit}))`;

  const row = await db()
    .prepare(
      `WITH g AS MATERIALIZED (
         SELECT day, visitor, path, referrer, country, as_org, device,
                COUNT(*) AS n, SUM(entry) AS entries
           FROM page_views WHERE env = ?1 AND day >= ?2
          GROUP BY day, visitor, path, referrer, country, as_org, device),
       v AS MATERIALIZED (
         SELECT day, visitor, country, as_org, device, SUM(n) AS n, SUM(entries) AS entries
           FROM g GROUP BY day, visitor, country, as_org, device)
       SELECT
         (SELECT json_group_array(json_object('day', day, 'views', views, 'visitors', visitors, 'visits', visits))
            FROM (SELECT day, SUM(n) AS views, COUNT(DISTINCT visitor) AS visitors, SUM(entries) AS visits
                    FROM v GROUP BY day ORDER BY day)) AS daily,
         ${top("g", "path", 25)} AS topPages,
         ${top("g", "referrer", 20, "referrer IS NOT NULL")} AS referrers,
         ${top("v", "country", 20)} AS countries,
         ${top("v", "as_org", 30)} AS networks,
         ${top("v", "device", 5)} AS devices`,
    )
    .bind(envName, since)
    .first<Record<string, string>>();

  const list = <T,>(name: string) => JSON.parse(row?.[name] ?? "[]") as T[];
  const daily = list<VisitorSummary["daily"][number]>("daily");
  // Visitors are counted per day, so the window's totals are the days added up.
  const sum = (key: "views" | "visitors" | "visits") => daily.reduce((total, d) => total + d[key], 0);

  return {
    days,
    pageViews: sum("views"),
    visits: sum("visits"),
    dailyVisitors: sum("visitors"),
    daily,
    topPages: list("topPages"),
    referrers: list("referrers"),
    countries: list("countries"),
    networks: list("networks"),
    devices: list("devices"),
  };
}
