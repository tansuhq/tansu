# Hosting Tansu for others

What a managed host such as PikaPods needs to know to run Tansu, and what is still missing. The [operations guide](operations.md) has the details of each point.

Measured on 2026-12-23, on the amd64 image of `main` at `bb9d191`, with Docker on a 4-core machine. The numbers will move; [how they were taken](#how-the-numbers-were-taken) is below. arm64 is built and smoke-tested by CI on every merge, but not measured here.

## At a glance

| | |
|---|---|
| Containers | One. No other database, cache or mail server. |
| Image | 99 MB compressed, 396 MB unpacked. Not published yet ([#353](https://github.com/tansuhq/tansu/issues/353)). |
| CPUs | amd64 and arm64. |
| Port | 7070, plain HTTP (`TANSU_PORT` changes it). The proxy in front does TLS. One port; no WebSocket, no server-sent events. |
| Volume | `/data`, and nothing else: database, backups, installed plugins. An owner may have the backups copied to a second one ([operations](operations.md#a-second-folder)); a host's own backup of `/data` does the same. |
| User | uid and gid 1000. Another one works if it owns `/data`. |
| Memory | 256 MB is enough, 512 MB is comfortable. |
| CPU | Idle but for a few daily jobs. Ready in 2 seconds with 2 cores, in 5 with half a core. |
| Disk | 5 MB for three invented years with three backups. 1 GB leaves ample room. |
| Health | `GET /health` when the process answers, `GET /ready` when the data is open and the plugins are loaded. The image has a `HEALTHCHECK`. |
| Stop | `SIGTERM`; it stops in under a second, or up to 5 when a job is running. |
| Outbound | None is needed to run. See [the network](#the-network). |
| Accounts | Always required. The first visitor creates the administrator: see [the first visit](#the-first-visit). |
| Licence | AGPL-3.0-only. Hosting it for a price is allowed; whoever hosts a modified version offers its source to its users. |

## Variables to set

| Variable | Value | Why |
|---|---|---|
| `TANSU_PUBLIC_URL` | the instance's `https://` address | Without it session cookies are not `Secure` and passkeys are off. It has to follow a change of domain; passkeys registered on the old host stop working, passwords don't. |
| `TANSU_SETUP_CODE` | a random code per instance, shown to its owner | Only the owner can create the administrator. |
| `TANSU_TRUSTED_PROXIES` | the addresses the host's proxy connects from | Failed logins are then counted by visitor, not all together. |
| `TANSU_UPDATE_CHECK` | `false`, if the host updates the image | The notice would ask the owner for something only the host can do. |

No other variable is needed. Language, currency and time zone are chosen on the first visit and stored in the database, so `TZ` and `LANG` have no effect. [Every variable](operations.md#configuration) also has a `_FILE` form.

Do not set `TANSU_TRUSTED_HEADER` unless the host's proxy signs users in itself and strips that header from what visitors send.

## The volume

- It must be writable by the user the container runs as. A named Docker volume is; a folder of the host that belongs to root is not, and the server then restarts over and over with `unable to open database file` ([#364](https://github.com/tansuhq/tansu/issues/364)).
- It must be a local disk. The database is SQLite in WAL mode, which does not work over a network file system.
- The rest of the file system can be read-only, all capabilities can be dropped, and `no-new-privileges` can be set.
- Copying a running instance's `tansu.sqlite` alone can miss the latest writes, which are in `tansu.sqlite-wal`. Stop or pause the container and copy the whole of `/data`, or copy `/data/backups`: each file there is a whole database. Do not count on a recent one: scheduled backups are off until the owner turns them on in Settings → Backups, and may be weekly or monthly.
- Restoring is putting `/data` back.

## The network

- **In.** The restore of a database is one request of up to 256 MiB; a proxy with a lower limit blocks larger files. Everything else is small.
- **Out.** The npm registry, when an administrator opens the plugin catalog or installs a plugin; the update check, once a day, unless it is off; Google and Yahoo, only if the owner sets up the sheet connector or turns the price plugin on. With no network at all the instance starts and works.
- `/mcp` serves AI assistants, which carry a token of their own. If the host puts a login in front of the instance, that path has to pass without it.
- `X-Forwarded-For` is read only from the proxies in `TANSU_TRUSTED_PROXIES`, and only to count failed logins by visitor. Without it, 20 failures by anyone block new logins for up to 15 minutes. The other `X-Forwarded-*` headers are ignored.

## The first visit

A new instance shows its setup page to whoever opens it, and that person becomes the administrator. The page closes for good once somebody has used it. Between the start of the container and that moment, a stranger who finds the address can take the instance; the owner then gets a login page and knows. To rule that out, start each instance with a random `TANSU_SETUP_CODE` and show it to the owner: setup then asks for it.

An owner who forgets the password needs one command inside the container, [`reset-password`](operations.md#a-lost-password), so a host must offer a shell or run it for them.

When something breaks, the [diagnostics command](operations.md#diagnostics) prints a file without personal data that the owner can send to the host or to Tansu.

## Upgrades

- Replace the image and start the container on the same `/data`. Migrations run at boot, after a backup taken by Tansu itself.
- There is no way back to an older image once a newer one has migrated the data: the older one refuses to start, and needs the backup from before.
- Plugins the owner installed stay. One that does not accept the new version is not loaded and is shown as such; it cannot stop the instance.
- Plugin installs restart the server inside the container. The container itself does not exit, and the host has nothing to do.

## What is missing

| Gap | Where |
|---|---|
| No published image | [#353](https://github.com/tansuhq/tansu/issues/353) |
| An unclear error when `/data` is not writable | [#364](https://github.com/tansuhq/tansu/issues/364) |

Contacting a host is the maintainer's decision ([process](process.md#permissions)). PikaPods publishes [what it asks of an app](https://help.pikapods.com/faq/app-developers.html): an open licence that allows commercial hosting, an official image, one container and one port, a login on by default, active development and modest resources. Tansu lacks the official image. It also asks authors to wait until the app is established, and it does not go back to older versions, as Tansu does not.

## How the numbers were taken

- **Image size:** `docker save` through `gzip`, and `du` inside the container.
- **Memory:** the peak of the container's memory cgroup, page cache included. 183 MB with 3 years of the invented household ([`scripts/demo-data`](../scripts/demo-data/household.mjs)) imported in five plugins and three backups taken; 276 MB with a limit of 512 MB while the browser tests ran, which install a plugin through npm.
- **256 MB:** the same browser tests, plugin install included, all pass with a limit of 256 MB, no swap and one core. The peak is the limit itself, since the page cache fills it, and nothing was killed.
- **Start:** from `docker run` on an empty volume to the first 200 of `/ready`.
- **Other user, read-only file system, no capabilities, no network, volume owned by root:** one container each, looking at `/ready` and the log.

A plugin made by someone else can use more memory than this.
