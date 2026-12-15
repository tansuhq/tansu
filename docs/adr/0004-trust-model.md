# 0004. Plugins are trusted, in-process code

- Status: accepted
- Source: founding brief, D4
- Date: 2026-12-15

## Context

Plugins need the database, the network and the scheduler. Isolating them costs either performance and memory (a process per plugin on a Raspberry Pi) or ecosystem compatibility (a JavaScript sandbox that cannot run npm packages). The household admin who installs a plugin is the same person whose data it touches.

## Decision

- An installed plugin runs in the server process with the core's privileges, including direct access to the SQLite file. There is no sandbox in v1.
- The docs and the install dialog say this in plain words. A plugin not listed in `verified.json` carries a visible warning in the catalog and in the dialog.
- What v1 does enforce at install time: no lifecycle scripts (`--ignore-scripts`), no native code (a scan for `.node` binaries and `binding.gyp`, [ADR 0022](0022-runtime-plugin-install.md)), exact versions pinned by a lockfile with integrity hashes, and a backup before every change.
- Isolation is a v2 topic: worker threads, the Node permission model, or Dynamic Workers on Cloudflare.

## Alternatives rejected

- **A worker thread per plugin.** Contracts would become message passing, every query would be serialised twice, and a worker still shares the process's file-system and network privileges unless the permission model restricts them.
- **The Node permission model per plugin.** It applies to the whole process, not to a module, so it cannot treat plugins differently from the core.
- **A process per plugin.** Memory and start-up time multiply on the expected hardware, and the inter-process protocol becomes a public surface.
- **A WebAssembly or QuickJS sandbox.** It cannot run arbitrary npm packages, which is the point of the plugin model.

## Consequences

- The security model ([docs/security-model.md](../security-model.md)) treats "a malicious plugin" as out of scope once an admin has installed it, and treats any way to install one *without* an admin as in scope.
- Rules that SQLite cannot enforce, such as "a plugin touches only its own tables", are static checks for the standard plugins and documented rules for everyone else ([ADR 0006](0006-storage.md)).
- Because the core uses `node:sqlite` rather than a native driver ([ADR 0021](0021-sqlite-driver.md)), the server can later run under `node --permission` without `--allow-addons`, which refuses native code to every plugin at once. That is a cheap hardening step to evaluate in M2, not a v1 commitment.
- The trade-off is recorded in [accepted-risks.md](../architecture/accepted-risks.md#ar-1-plugins-run-in-process-with-the-cores-privileges).
