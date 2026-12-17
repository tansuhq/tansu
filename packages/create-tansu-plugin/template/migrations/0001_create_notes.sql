-- Each note one row. Migrations are append-only: change the table in 0002, never here.
CREATE TABLE __PLUGIN_PREFIX___notes (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL,
  created_on TEXT NOT NULL -- YYYY-MM-DD, the instance's date
);
