# 0025. Google Sheets without a GCP project

- Status: proposed (stub; the spike runs in M7)
- Source: spike S5
- Date: 2026-12-15

## Context

The `google-sheets` connector's baseline authentication is a service account, as the predecessor uses: the user creates a Google Cloud project, enables the Sheets API, creates a service account, downloads its key and shares the sheet with the account's address. Every step is reasonable for a developer and a wall for most household users.

An alternative is an **Apps Script bridge**: a small script bound to the user's sheet, deployed as a web app, that answers Tansu's requests and authenticates them with a shared secret. It needs no Cloud project: the user pastes a script, deploys it, and pastes the URL and secret into Tansu.

## Questions the spike must answer

1. **Quotas.** Apps Script's daily limits on executions and URL fetches for consumer accounts, against a schedule of one sync per hour plus "sync now".
2. **Authentication.** How the shared secret travels (header or body; Apps Script web apps expose limited request headers), how it is rotated, and what an attacker who learns the deployment URL can do without the secret.
3. **Latency and size.** Cold-start time of a web-app execution and the payload size limit, measured on a synthetic sheet of a few thousand rows across the shapes in [ADR 0008](0008-spreadsheets.md).
4. **Writes.** Whether mirror-out mode (protected tabs) works through the bridge, or stays service-account only.
5. **Maintenance.** How the script is versioned and upgraded when the connector changes, without the user re-deploying by hand each time.

## Decision

Deferred to M7. Until then the connector is designed against an interface with two implementations in mind (service account, bridge), and ships the service account first.

## Consequences

- The connector's sync code depends on a small "sheet client" interface, not on the Sheets REST API directly.
- If the bridge proves viable it becomes the default in the setup wizard, and this record is rewritten with the evidence and set to accepted.
