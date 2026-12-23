-- A copy of what Yahoo Finance answered: it can always be fetched again.
-- The instruments are those another plugin asked about.

CREATE TABLE yahoo_prices_instruments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  exchange TEXT, -- a market identifier code (ISO 10383)
  yahoo_symbol TEXT NOT NULL, -- what Yahoo calls it
  currency TEXT CHECK (currency GLOB '[A-Z][A-Z][A-Z]'), -- of the closes; NULL until Yahoo first answers
  asked_on TEXT NOT NULL, -- the last day a plugin asked, YYYY-MM-DD
  tried_at TEXT, -- when Yahoo was last asked, ISO 8601
  as_of TEXT, -- when it last answered, ISO 8601
  problem TEXT CHECK (problem IN ('unknown', 'failed')) -- of the last try; NULL when it went well
) STRICT;

CREATE UNIQUE INDEX yahoo_prices_instruments_symbol ON yahoo_prices_instruments (symbol, ifnull(exchange, ''));

CREATE TABLE yahoo_prices_closes (
  instrument_id INTEGER NOT NULL REFERENCES yahoo_prices_instruments (id) ON DELETE CASCADE,
  date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'), -- the exchange's own day
  close REAL NOT NULL CHECK (close > 0),
  PRIMARY KEY (instrument_id, date)
) STRICT, WITHOUT ROWID;
