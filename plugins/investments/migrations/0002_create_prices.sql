-- Prices typed by the user, in the instance's base currency: for an
-- instrument no price plugin knows, or an instance without one.

CREATE TABLE investments_prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_id INTEGER NOT NULL REFERENCES investments_instruments (id) ON DELETE RESTRICT,
  date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'), -- YYYY-MM-DD
  price REAL NOT NULL CHECK (price > 0), -- of one unit, in currency units: finer than a minor unit
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (instrument_id, date)
) STRICT;

CREATE INDEX investments_prices_date ON investments_prices (date, id);
