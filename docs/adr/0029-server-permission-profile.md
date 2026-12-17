# 0029. The server runs under Node's permission model, and npm runs in the supervisor

- Status: accepted
- Source: the M2-24 report (issue 129), and the maintainer's approval of issue 130 on 2026-12-17
- Date: 2026-12-17

## Context

[ADR 0004](0004-trust-model.md) runs plugins in the server process and names the Node permission model as a hardening step to evaluate in M2. The M2-24 report measured it on Node 26.15 in the image. The profile that keeps the server working while the server runs npm itself needs `--allow-child-process`. With that flag, plugin code can start `sh` and read any file the `node` user can, so the model hardens almost nothing. Without it, the server cannot install plugins. The supervisor already loads no plugin code ([ADR 0022](0022-runtime-plugin-install.md)).

## Decision

- The supervisor spawns the server with `--permission --allow-fs-read=<app> --allow-fs-read=<data> --allow-fs-write=<data> --allow-net`. `<app>` is the repository root (`/app` in the image) and `<data>` is `TANSU_DATA_DIR`. It passes no `--allow-child-process`, `--allow-addons`, `--allow-worker` or `--allow-wasi`. The supervisor itself stays unrestricted.
- npm leaves the server process. The installer still decides every call, but it sends the arguments to the supervisor over the child's IPC channel, and the supervisor runs npm and answers with the result. The install dialog keeps its synchronous answers.
- The supervisor runs only the three calls the pipeline makes, matched exactly: `install` of one exact registry version from `TANSU_NPM_REGISTRY`, `uninstall` of one package name, and the offline `ci` of a rollback, each with the prefix, cache and `--ignore-scripts` of ADR 0022. Anything else is refused. So is any call while `<data>/plugins/.npmrc` exists, because npm reads a project `.npmrc` and plugin code can write one.
- Run without the supervisor (`node apps/server/dist/src/main.js`), the server has no IPC channel and runs npm itself, without the profile, as before. That is for development only.

## Alternatives rejected

- **The profile with `--allow-child-process` and npm's own paths granted** (the report's p4). It passes the e2e test, but `sh` escapes it, and it grants npm's install paths to plugin code.
- **The server writes the request to the marker and exits, and the supervisor runs npm before the next boot.** It works, but every npm and native-code failure would only reach the admin after a restart, through a new status file, and the dry run and the install would answer differently.
- **A permission profile per plugin.** The model applies to the whole process ([ADR 0004](0004-trust-model.md)).

## Consequences

- Plugin code (and the core) can no longer start processes, load native addons, start worker threads, write outside `<data>`, or read outside `<app>` and `<data>`. `process.dlopen` fails with `ERR_DLOPEN_DISABLED`, on top of the installer's scan (rule 23).
- It still can read and write `<data>`, the database and the plugin tree included, and reach any host: `--allow-net` has no host list and is experimental in Node 26. The trust model between plugins and the core is unchanged (AR-1).
- `TANSU_DATA_DIR` must be a directory the server can be granted on its own, never `/` or the app directory.
- A plugin that needs a child process, a worker or WebAssembly through WASI does not work. None of the planned plugins does.
- The broker is one more message type between two processes. A compromised server can ask for the three allowed calls, which install no scripts and touch only the plugin tree, which it can already write.
