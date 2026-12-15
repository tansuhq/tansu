# 0016. Everything mutable under `/data`

- Status: accepted
- Source: founding brief, D16
- Date: 2026-12-15

## Context

Most users run Tansu as a container on a Raspberry Pi or a NAS; some will want a managed host such as PikaPods to run it for them. Both need the same things: one volume to back up, configuration through the environment, health endpoints, an image for their CPU, and a process that does not run as root. The project itself never hosts user data.

## Decision

- **One volume.** Everything mutable lives under `/data`:

  ```
  /data
    tansu.sqlite     # system of record
    plugins/         # npm prefix for runtime-installed plugins and themes
                     # (package.json, package-lock.json, node_modules, npm cache)
    backups/         # VACUUM INTO snapshots
  ```

- **Configuration** comes from `TANSU_*` environment variables, validated with zod at boot; a process with invalid configuration exits with a message naming the variable. Every secret also accepts a `*_FILE` variant for Docker secrets. `TANSU_PUBLIC_URL` decides cookie security and absolute links.
- **Endpoints.** `/health` answers when the process is alive. `/ready` answers when the database is open, migrations are applied and plugins are loaded.
- **Backups.** Before any migration, plugin install, upgrade or purge, the core takes a `VACUUM INTO` snapshot in `/data/backups`. Scheduled backups have a configurable retention.
- **Image.** Multi-arch (amd64 and arm64), based on the official `node:26-alpine` image pinned to an exact patch version and digest, running as the image's unprivileged `node` user (uid 1000). Dependabot proposes base-image updates; majors are left to a human.
- **Default port** `7070` (provisional; `TANSU_PORT` overrides it), chosen to stay clear of the 8080/3000 ports other self-hosted apps on the same box tend to take.

## Alternatives rejected

- **Several volumes** (data, plugins, backups). More for a user to map and back up, and a backup that misses the plugins volume restores into a broken instance.
- **A configuration file.** Managed hosts and compose files speak environment variables; a file would need its own mount and its own validation story.
- **A root process that drops privileges.** Nothing Tansu does needs root.

## Consequences

- A `docker run -v tansu:/data -p 7070:7070 ghcr.io/tansuhq/tansu` is a complete install.
- Restoring an instance is restoring `/data`. Plugins reinstall from the lockfile if `node_modules` is missing.
- Backups live on the same volume as the database, which protects against a bad migration but not against losing the disk. The docs tell users to copy `/data/backups` elsewhere; an off-box target is a later feature.
- The list of environment variables is part of the public surface and lives in the operations docs once Phase 1 creates them.
