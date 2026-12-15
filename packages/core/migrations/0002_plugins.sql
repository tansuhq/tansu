-- What the last boot did with each discovered plugin (docs/plugin-api.md,
-- Lifecycle). Keyed by npm package name: a package with a broken manifest
-- has no plugin id.

CREATE TABLE _tansu_plugins (
  package_name TEXT PRIMARY KEY,
  plugin_id TEXT,
  version TEXT,
  source TEXT NOT NULL CHECK (source IN ('standard', 'installed')),
  state TEXT NOT NULL CHECK (state IN ('ready', 'disabled')),
  reason TEXT,
  updated_at TEXT NOT NULL
) STRICT;
