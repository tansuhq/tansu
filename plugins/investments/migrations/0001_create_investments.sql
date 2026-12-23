-- What the household holds on the market, as the trades that built it up:
-- units held, cost and gains are worked out from them, never stored.
-- AUTOINCREMENT, so that no id is ever used twice.

CREATE TABLE investments_instruments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL CHECK (symbol <> '' AND symbol = upper(symbol)),
  exchange TEXT CHECK (exchange GLOB '[A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9]'), -- a market identifier code (ISO 10383)
  isin TEXT,
  version INTEGER NOT NULL DEFAULT 1
) STRICT;

-- One without an exchange is an instrument of its own: UNIQUE alone would
-- take any number of them, as SQL holds no two NULLs equal.
CREATE UNIQUE INDEX investments_instruments_symbol ON investments_instruments (symbol, ifnull(exchange, ''));

CREATE TABLE investments_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_id INTEGER NOT NULL REFERENCES investments_instruments (id) ON DELETE RESTRICT,
  date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'), -- YYYY-MM-DD
  kind TEXT NOT NULL CHECK (kind IN ('buy', 'sell', 'dividend', 'fee')),
  quantity REAL NOT NULL CHECK (quantity >= 0), -- units, which may be fractions; 0 for a dividend or a fee
  amount INTEGER NOT NULL CHECK (amount >= 0), -- minor units: the trade's value, the dividend or the fee
  fees INTEGER NOT NULL DEFAULT 0 CHECK (fees >= 0), -- minor units, on top: a buy costs amount + fees
  connector TEXT, -- with external_id, set on rows a connector wrote
  external_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((quantity > 0) = (kind IN ('buy', 'sell'))),
  CHECK ((connector IS NULL) = (external_id IS NULL)),
  UNIQUE (connector, external_id)
) STRICT;

CREATE INDEX investments_transactions_instrument ON investments_transactions (instrument_id, date);
CREATE INDEX investments_transactions_date ON investments_transactions (date, id);
