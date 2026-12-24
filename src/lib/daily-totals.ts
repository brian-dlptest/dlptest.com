// Saved per-day totals behind the /admin/traffic reports (D1 ANALYTICS_DB, schema in
// migrations/0005_daily_totals.sql).
//
// Adding up 90 days of raw rows on every load took seconds and could trip D1's
// "overloaded" limit, which also blocks the writes that record visits. A finished day
// never changes, so it's added up once and saved; only today is read from raw rows.
//
// The SQL text is built only from the report definitions in this repo. Request values
// are always bound.

export interface DailyReport {
  name: "views" | "mcp";
  table: "page_views" | "mcp_calls";
  /** Summed next to the row count: visits for page views, errors for MCP. */
  extra: string;
  /** What to count by, each a column of `table`. `limit` is how many the report shows. */
  lists: Record<string, { column: string; where?: string; limit: number }>;
}

export interface TotalRow {
  key: string;
  n: number;
  people: number;
  extra: number;
}

export interface DailyReportResult {
  /** One per day with any rows, oldest first; `key` is the day. */
  daily: TotalRow[];
  /** Per-day rows of the lists named in `perDay`. */
  perDay: (TotalRow & { list: string; day: string })[];
  lists: Record<string, TotalRow[]>;
}

/** Rows for daily_totals (day, list, key, n, people, extra) from the raw table. */
function totalsSql(report: DailyReport, dayFilter: string): string {
  const lists = Object.entries(report.lists);
  const columns = [...new Set(lists.map(([, l]) => l.column))].join(", ");
  const filters = lists.filter(([, l]) => l.where);
  return `
    SELECT g.day AS day, l.value AS list,
           CASE l.value WHEN 'day' THEN ''
             ${lists.map(([name, l]) => `WHEN '${name}' THEN COALESCE(g.${l.column}, '(unknown)')`).join(" ")}
           END AS key,
           SUM(g.n) AS n, COUNT(DISTINCT g.visitor) AS people, SUM(g.extra) AS extra
      FROM (SELECT day, visitor, ${columns}, COUNT(*) AS n, SUM(${report.extra}) AS extra
              FROM ${report.table} WHERE env = ?1 AND ${dayFilter}
             GROUP BY day, visitor, ${columns}) AS g
     CROSS JOIN json_each('${JSON.stringify(["day", ...lists.map(([name]) => name)])}') AS l
     WHERE ${filters.length ? `CASE l.value ${filters.map(([name, l]) => `WHEN '${name}' THEN ${l.where}`).join(" ")} ELSE 1 END` : "1"}
     GROUP BY 1, 2, 3`;
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The last `days` UTC days, today included (today is partial). */
export async function loadDailyReport(
  db: D1Database,
  report: DailyReport,
  envName: string,
  days: number,
  perDay: string[] = [],
): Promise<DailyReportResult> {
  const now = Date.now();
  const since = isoDay(now - (days - 1) * 86_400_000);
  // Days before this one are finished. The 10 minutes let writes that were still in
  // flight at midnight land before the day is saved for good.
  const open = isoDay(now - 10 * 60_000);

  const [first, saved] = await db.batch<{ day: string | null }>([
    db.prepare(`SELECT MIN(day) AS day FROM ${report.table} WHERE env = ?1`).bind(envName),
    db
      .prepare("SELECT day FROM daily_totals WHERE env = ?1 AND report = ?2 AND list = 'day' AND day >= ?3")
      .bind(envName, report.name, since),
  ]);
  const have = new Set(saved.results.map((r) => r.day));
  const missing: string[] = [];
  const firstDay = first.results[0]?.day;
  if (firstDay) {
    for (let t = Date.parse(firstDay > since ? firstDay : since); isoDay(t) < open; t += 86_400_000) {
      if (!have.has(isoDay(t))) missing.push(isoDay(t));
    }
  }
  if (missing.length > 0) {
    await db
      .prepare(
        `INSERT OR REPLACE INTO daily_totals (env, report, day, list, key, n, people, extra)
         SELECT ?1, '${report.name}', day, list, key, n, people, extra
           FROM (${totalsSql(report, "day IN (SELECT value FROM json_each(?2))")})`,
      )
      .bind(envName, JSON.stringify(missing))
      .run();
  }

  const limits = Object.entries(report.lists).map(([name, l]) => `WHEN '${name}' THEN ${l.limit}`).join(" ");
  const names = ["day", ...Object.keys(report.lists)].map((name) => `'${name}'`).join(", ");
  const row = await db
    .prepare(
      `WITH t AS MATERIALIZED (
         SELECT day, list, key, n, people, extra FROM daily_totals
          WHERE env = ?1 AND report = '${report.name}' AND list IN (${names}) AND day >= ?2 AND day < ?3
         UNION ALL
         SELECT day, list, key, n, people, extra FROM (${totalsSql(report, "day >= ?3")})),
       ranked AS (
         SELECT list, key, n, people, extra,
                ROW_NUMBER() OVER (PARTITION BY list ORDER BY ${report.name === "views" ? "people DESC, n DESC" : "n DESC"}, key) AS place
           FROM (SELECT list, key, SUM(n) AS n, SUM(people) AS people, SUM(extra) AS extra
                   FROM t WHERE list <> 'day' GROUP BY list, key))
       SELECT
         (SELECT json_group_array(json_object('key', day, 'n', n, 'people', people, 'extra', extra))
            FROM (SELECT * FROM t WHERE list = 'day' ORDER BY day)) AS daily,
         (SELECT json_group_array(json_object('list', list, 'day', day, 'key', key, 'n', n, 'people', people, 'extra', extra))
            FROM t WHERE list IN (SELECT value FROM json_each(?4))) AS perDay,
         (SELECT json_group_array(json_object('list', list, 'key', key, 'n', n, 'people', people, 'extra', extra))
            FROM (SELECT * FROM ranked WHERE place <= CASE list ${limits} END ORDER BY list, place)) AS top`,
    )
    .bind(envName, since, open, JSON.stringify(perDay))
    .first<{ daily: string; perDay: string; top: string }>();

  const lists: DailyReportResult["lists"] = Object.fromEntries(Object.keys(report.lists).map((name) => [name, []]));
  for (const { list, ...rest } of JSON.parse(row?.top ?? "[]") as (TotalRow & { list: string })[]) lists[list].push(rest);
  return { daily: JSON.parse(row?.daily ?? "[]"), perDay: JSON.parse(row?.perDay ?? "[]"), lists };
}
