# 0015. No telemetry

- Status: accepted
- Source: founding brief, D15
- Date: 2026-12-15

## Context

The first principle is that financial data stays with the user and the project never receives it. Telemetry, crash reporting and "anonymous usage statistics" are the usual ways a self-hosted product leaks data back to its makers, usually more than they intended.

## Decision

- **No telemetry**, no analytics, no crash reports to the project. A user who wants error reporting configures their own sink.
- **Outbound traffic** comes only from the plugins the user installs (price feeds, Google Sheets) and from the optional update check.
- **The update check** fetches a static version manifest, sends nothing (no query string, no instance id, no version in the User-Agent; the comparison happens locally), and can be turned off with `TANSU_UPDATE_CHECK=false`. Provisionally the manifest is a JSON file published by the release workflow to the organisation's GitHub Pages; the host still sees the instance's IP address, and the docs say so.
- **Support works from a diagnostics bundle** ([a command and an admin route](../operations.md#diagnostics), and a button in the admin UI): versions, the plugin list, migration state and recent logs, with amounts, descriptions, merchant names and account names redacted. The issue template asks for it and forbids real data.
- **Logs** are structured JSON and never contain amounts or descriptions.

## Alternatives rejected

- **Opt-in telemetry.** Even opt-in, it makes the project a data processor, needs a privacy policy and infrastructure, and invites pressure to widen what is collected.
- **No update check at all.** Self-hosted instances that never learn about security releases are a worse privacy outcome than one static file fetch.

## Consequences

- Plugin docs state what each standard plugin sends where (the price plugin sends ticker symbols to the price provider; the Sheets connector reads the sheets it is given).
- The redaction in the diagnostics bundle is security-sensitive, is tested with synthetic data containing every field class, and its changes need a human merge.
- The project has no usage numbers. Feedback comes from issues and discussions.
