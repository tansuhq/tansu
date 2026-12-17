-- Scheduled jobs (docs/plugin-api.md, Scheduled jobs): one row per plugin
-- job, keyed by the name the plugin gives it. The scheduler reads next_run_at
-- at boot to run a missed job once, and the admin sees the last run.

CREATE TABLE _tansu_jobs (
  plugin_id TEXT NOT NULL,
  name TEXT NOT NULL,
  next_run_at TEXT NOT NULL,
  last_started_at TEXT,
  last_finished_at TEXT,
  last_outcome TEXT CHECK (last_outcome IN ('ok', 'failed')),
  last_error TEXT,
  PRIMARY KEY (plugin_id, name)
) STRICT;
