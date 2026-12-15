# 0022. Runtime install: npm in the image, a native-code scan, lockfile rollback

- Status: accepted
- Source: spike S2
- Date: 2026-12-15

## Context

[ADR 0002](0002-plugin-install.md) installs plugins at runtime with npm into `/data/plugins` and restarts the server. The spike had to answer: what npm costs in the runtime image, whether `--ignore-scripts` keeps install-time code from running, how the lockfile behaves under a custom prefix, and how the supervisor restarts and rolls back.

## Evidence

Measured on 2026-12-15 with the official `node:26-alpine` image (pulled from the public ECR mirror of Docker's official images; Docker Hub rate-limited the session) and Node 26.15.0's bundled npm.

**Image**

| | |
|---|---|
| `node:26-alpine`, amd64, uncompressed | 251.7 MB |
| Node | 26.15.0, `node` binary 139.5 MB |
| npm | 11.21.3, 18.1 MB, 118 bundled packages |
| yarn, corepack | absent |
| Alpine | 3.25 |
| Unprivileged user | `node`, uid 1000 |

Removing npm would save about 7% of the image and remove the install feature. It stays.

**Install behaviour** (npm 11.21.3, a fixture plugin whose `preinstall` and `postinstall` scripts write marker files, depending on a real registry package)

```sh
npm install --prefix data/plugins --ignore-scripts --no-audit --no-fund \
  --cache data/plugins/.npm-cache ./tansu-plugin-fixture-1.0.0.tgz
```

- Neither lifecycle script ran: no marker file.
- The prefix gained `package.json` and `package-lock.json`, with a `sha512` integrity hash for every package, registry dependencies included.
- Install time: 0.5 s for two packages.

**Rollback**

```sh
cp snapshot/package.json snapshot/package-lock.json data/plugins/
npm ci --prefix data/plugins --ignore-scripts --offline --no-audit --no-fund \
  --cache data/plugins/.npm-cache
```

After installing an extra package and restoring the snapshot, `npm ci --offline` rebuilt `node_modules` to the snapshot's exact contents in 0.34 s, with no network, from the cache kept on the volume.

**What `--ignore-scripts` does not stop.** `npm install --ignore-scripts better-sqlite3@13.2.0` into the same prefix placed eight prebuilt `.node` binaries and a `binding.gyp` in `node_modules`, with no script involved. `--ignore-scripts` prevents code from running at install time; it does not keep native code out of the tree.

## Decision

**Image.** `node:26-alpine`, pinned to an exact patch version and digest, npm kept. The server runs as `node`.

**Install, upgrade, removal** (admin only), in order:

1. Resolve the requested package to an exact version from the registry (`TANSU_NPM_REGISTRY`, default the public npm registry). Read its manifest from the registry metadata, without installing, and check `engines.tansu`, the `tansu` manifest schema and whether every `requires` contract can be satisfied by what is installed plus what the package provides.
2. Snapshot `/data/plugins/package.json` and `package-lock.json` into `/data/plugins/.previous/`.
3. Run `npm install --prefix /data/plugins --ignore-scripts --no-audit --no-fund --cache /data/plugins/.npm-cache <package>@<exact version>` (or `npm uninstall`).
4. **Scan** the resulting tree: any `.node` file, any `binding.gyp`, or any package with `"gypfile": true` fails the install. On failure, restore the snapshot with `npm ci --offline` and report.
5. Take a database backup (`VACUUM INTO`).
6. Write a pending-change marker naming the plugin and the snapshot, and ask the supervisor to restart the server.

**Supervisor.** A small parent process (`apps/server`) spawns the server as a child and polls `/ready`.

- On a normal exit or crash with no pending change, it restarts the server with back-off.
- After a plugin change, if the server does not reach `/ready` within the boot timeout, it tries once more. **Two failures in a row**: it restores the snapshot with `npm ci --offline` and boots again.
- If that boot also fails, it starts the server in **safe mode** (`TANSU_SAFE_MODE=1`): every third-party plugin disabled, standard plugins loaded, and a banner for the admin naming the plugin in the pending-change marker as the likely cause, with its last log lines.
- When the server reaches `/ready`, the marker is cleared.

The same path serves upgrades. Uninstall keeps the plugin's tables; purge is a separate action with its own backup.

## Alternatives rejected

- **pnpm.** Its content-addressed store is attractive, but it is not in the image and would be one more binary to update; npm's lockfile and offline cache already give integrity and rollback.
- **Fetching tarballs ourselves** and checking their integrity. It means reimplementing dependency resolution, which npm does.
- **No npm in the image, installs through a sidecar container.** It breaks "one `docker run`".
- **Trusting `--ignore-scripts` to exclude native code.** The spike shows it does not.

## Consequences

- npm runs only when an admin acts, as the unprivileged `node` user, with scripts disabled; its network egress during an install is the registry.
- The npm cache lives on the volume so rollback works offline; it grows with every version installed, and Settings offers to prune it.
- An npm vulnerability in the install path is a Tansu vulnerability. Recorded in [accepted-risks.md](../architecture/accepted-risks.md#ar-3-npm-ships-in-the-runtime-image).
- The pipeline is a supply-chain boundary: changes to it need a human merge ([docs/process.md](../process.md#areas-that-need-a-human-merge)). The e2e smoke test installs a fixture plugin from a local Verdaccio registry.
