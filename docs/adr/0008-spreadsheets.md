# 0008. Spreadsheets through a connector with three modes

- Status: accepted
- Source: founding brief, D8
- Date: 2026-12-15

## Context

Many people keep their finances in their own Excel or Google Sheet, with formulas they wrote and trust, and will not migrate to a new tool. The predecessor project used a sheet as its database and learned the costs: API quotas, latency on every read, and a dashboard that breaks when someone inserts a column.

## Decision

The `google-sheets` connector (and `csv`, for files) offers three modes, chosen per dataset:

1. **Read with mapping.** The user points at a tab in their own layout, and a wizard maps its columns to contract fields. Supported shapes: long (one row per transaction), wide (one row per month, a column per category or account), two header rows, one tab per month named `YYYY-MM`, and label/value parameter blocks matched by label, never by position. Parsing is locale-aware. Sync runs on a schedule and on "sync now", writing through ingestion contracts. Sheet-sourced rows are read-only in Tansu; their edit button opens the sheet.
2. **Mirror out.** Data Tansu owns is copied one way into dedicated, protected tabs (`Tansu · Expenses`) that the user's own formulas can reference.
3. **Import once**, for users who want to leave the sheet behind.

There is no two-way sync in v1. A formula cell is never overwritten. Reads are batched and back off on quota errors.

Authentication starts with a service account. Spike S5 ([ADR 0025](0025-google-auth-without-gcp.md)) evaluates an Apps Script bridge that needs no Google Cloud project.

## Alternatives rejected

- **Two-way sync.** A conflict between an edit in Tansu and an edit in a formula-driven sheet has no correct automatic resolution, and the Sheets API has no transactions. It may come in v2, for the long shape only.
- **Import only.** It asks the user to give up the sheet, which is the habit this feature exists to respect.
- **The sheet as system of record** (the predecessor's model). Every page load depends on a third-party API, its quota and its latency, and Tansu could not work offline.

## Consequences

- Domain plugins must support source-tagged, read-only rows next to rows entered in Tansu ([ADR 0006](0006-storage.md)).
- The mapping wizard is the connector's largest UI. It is shared with `csv`.
- The mirror mode writes into the user's sheet, so its tests run against a fake Sheets API with protected ranges and formula cells.
