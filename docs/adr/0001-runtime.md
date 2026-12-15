# 0001. Runtime: Docker, Node and SQLite, with a portable core

- Status: accepted
- Source: founding brief, D1
- Date: 2026-12-15

## Context

Tansu runs on the user's own hardware: a Raspberry Pi, a NAS, a small home server, occasionally a VPS or a managed host. One instance serves one household, so the data is small (tens of thousands of transactions over decades) and concurrent users are few. Many users are not developers: the install must be one `docker run`, and an upgrade must not lose data.

The maintainer's predecessor project runs on Cloudflare Pages Functions, and a serverless target (Workers + D1) is attractive for a later version: no hardware to look after, free at household scale. It is not worth building in v1, but v1 must not close the door on it.

## Decision

- **v1 target:** a Docker image running one Node process (the current LTS line, Node 26) under a thin supervisor, with SQLite as the database. The process serves the API and the built SPA.
- **HTTP layer:** Hono, which runs unchanged on Node and on Workers.
- **Portability gate.** `packages/core`, `packages/sdk`, `packages/contracts` and every standard plugin use Web APIs only: `fetch`, `Request`/`Response`, `URL`, `crypto.subtle`, `TextEncoder`, streams. `node:*` imports live only in `apps/server` and `packages/adapter-node`. Two gates enforce it from Phase 1: Biome's `noRestrictedImports` on the portable packages, and a test that bundles the core and each standard plugin for a neutral platform and fails on any Node built-in.
- Anything the portable code needs from the platform (the database driver, the filesystem, process control, password hashing) reaches it through an adapter interface defined in the core and implemented in `packages/adapter-node`.
- Plugins declare the runtimes they support in their manifest: `runtimes: ["node", "workerd"]`. A plugin that imports `node:*` declares `["node"]` only.
- The Cloudflare target is not built in v1.

## Alternatives rejected

- **PostgreSQL.** A second container to run, upgrade and back up, for a dataset that fits in a few megabytes. SQLite's single file makes backup a `VACUUM INTO` and restore a file copy, and D1 speaks the same SQL dialect.
- **Workers + D1 first.** Installing a plugin there means a commit to the user's repository and a rebuild: fine for developers, a wall for everyone else. It also ties the first release to D1's limits and to a Cloudflare account.
- **Deno or Bun.** Both run npm packages, but the plugin ecosystem Tansu borrows from (Homebridge) and the people who write such plugins are on Node, and Node's LTS lines give a predictable support window for a self-hosted product.
- **A desktop app (Electron, Tauri).** A household shares the dashboard from several devices; a server on the LAN does that, a desktop app does not.

## Consequences

- The database interface is asynchronous everywhere, even though the Node driver is synchronous: D1 is asynchronous, and Drizzle 1.0 already exposes one asynchronous API over both ([ADR 0021](0021-sqlite-driver.md)).
- Password hashing goes through an adapter: Node 26 has a native argon2id (`node:crypto`), Web Crypto does not ([ADR 0011](0011-users-and-auth.md)).
- Node-specific features (the supervisor, safe mode, runtime npm installs, `VACUUM INTO` backups) live in `apps/server` and `packages/adapter-node`; their Workers equivalents are a v2 design problem.
- A plugin author who uses a Node API loses the future Cloudflare target, and the manifest says so.
