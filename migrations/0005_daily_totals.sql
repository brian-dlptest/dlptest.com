-- Database: dlptest-analytics (binding ANALYTICS_DB). Not the news or sponsor DB.
--
--   npx wrangler d1 execute dlptest-analytics --remote --file=migrations/0005_daily_totals.sql
--   npx cf d1 raw ef94b38a-1db5-4e09-a81d-6d0a5a3f57e4 --local --sql="$(cat migrations/0005_daily_totals.sql)"
--
-- Saved totals for each finished UTC day, so /admin/traffic doesn't re-add every
-- page view and MCP call each time it's opened. Filled by src/lib/daily-totals.ts
-- from page_views and mcp_calls: opening a report saves any finished day it's
-- missing. Everything here can be rebuilt from those two tables; if a report's
-- lists change, delete its rows and they fill in again.
--
-- One row per day, list and key. Visitors and callers are counted per day, so a
-- longer window is just these rows added up.

CREATE TABLE IF NOT EXISTS daily_totals (
  env     TEXT NOT NULL,                   -- production | staging | development
  report  TEXT NOT NULL,                   -- views | mcp
  list    TEXT NOT NULL,                   -- day (the day's total) | path | country | tool | ...
  day     TEXT NOT NULL,                   -- YYYY-MM-DD, UTC
  key     TEXT NOT NULL,                   -- the path, country, tool...; '' for list = 'day'
  n       INTEGER NOT NULL,                -- page views, or MCP requests
  people  INTEGER NOT NULL,                -- distinct visitors or callers that day
  extra   INTEGER NOT NULL,                -- views: visits. mcp: errors
  PRIMARY KEY (env, report, list, day, key)
) WITHOUT ROWID;
