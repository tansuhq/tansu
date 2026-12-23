-- From this month on another plugin reports the account (docs/contracts/v1.md,
-- asset-balances@1, Counting an account once): here it is worth zero. NULL
-- for an account tracked only here.

ALTER TABLE net_worth_accounts ADD COLUMN elsewhere_from TEXT
  CHECK (elsewhere_from GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'); -- YYYY-MM
