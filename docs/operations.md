# Operations

How a Tansu instance works and every setting it has. To install, upgrade, restore or move one, start from the [quick start](quick-start.md). Everything mutable lives under one volume, `/data` ([ADR 0016](adr/0016-hostability.md)).

## Running the container

The image is built from [`apps/server/Dockerfile`](../apps/server/Dockerfile) with the repository root as context, and published as `ghcr.io/tansuhq/tansu` from version 1.0.0 on ([which tags move](releasing.md#which-tags-move)). From a clone:

```sh
docker compose up --build
```

serves Tansu on <http://localhost:7070> and keeps everything mutable in the named volume `tansu-data` ([`compose.yaml`](../compose.yaml)). The image:

- runs on the official `node:26-alpine` image, pinned to an exact patch version and digest, with npm kept for plugin installs ([ADR 0022](adr/0022-runtime-plugin-install.md));
- runs as the image's `node` user (uid 1000); a bind mount for `/data` must be writable by that uid;
- starts the supervisor, which starts the server and restarts it when it exits;
- declares a `HEALTHCHECK` on `/health` and exposes port 7070.

On first boot the browser lands on `/setup`: the admin's username and password, the base currency, the UI language, the number format and the time zone. Until that form is sent, anyone who can reach the port can become the admin, so finish setup before exposing the instance, or set `TANSU_SETUP_CODE`. The instance settings live in the database (`_tansu_settings`), not in environment variables.

## Configuration

Tansu reads its configuration from `TANSU_*` environment variables once, at boot. A value that fails validation stops the process with a message that names the variable; the message never repeats the value, because some values are secrets. A `TANSU_*` name that Tansu does not know produces a warning and is otherwise ignored, so a typo shows up in the logs instead of silently doing nothing.

An empty value counts as unset: `TANSU_PORT=` in a compose file means the default.

| Variable | Default | Accepted values |
|---|---|---|
| `TANSU_PORT` | `7070` | A whole number from 1 to 65535: the port the server listens on. |
| `TANSU_DATA_DIR` | `/data` | An absolute path: the directory that holds the database, installed plugins and backups. The server may write only here and in `TANSU_BACKUP_COPY_DIR` ([ADR 0029](adr/0029-server-permission-profile.md)), so it must be a directory of its own: never `/`, the app directory or a parent of it. |
| `TANSU_PUBLIC_URL` | unset | The address users reach Tansu at, `http` or `https`, with an optional path and no credentials, query or fragment (`https://tansu.example.org`). A trailing slash is dropped. When it is `https`, session cookies are `Secure` ([security model](security-model.md)). Passkeys need it, with `https` and a domain name (or `http://localhost`): its host is the passkeys' relying party, so changing the host later makes the registered passkeys unusable. |
| `TANSU_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |
| `TANSU_NPM_REGISTRY` | `https://registry.npmjs.org/` | The npm registry plugins install from, `http` or `https`, with an optional path and no credentials, query or fragment (`http://verdaccio:4873/`). A trailing slash is added. The install pipeline and the catalog read package metadata from it, and installs pass it to npm ([plugin API](plugin-api.md#install-upgrade-and-removal)). Behind a proxy, set the usual `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`: the server and npm both follow them. |
| `TANSU_TRUSTED_HEADER` | unset | The header an authenticating proxy (Authelia, Authentik, oauth2-proxy…) sets to the signed-in username, such as `Remote-User`: letters, digits and hyphens, matched without regard to case. Needs `TANSU_TRUSTED_PROXIES`. The header must name an existing, enabled user; Tansu never creates one from it. |
| `TANSU_TRUSTED_PROXIES` | unset | The reverse proxies in front of Tansu: a comma-separated list of IPv4 or IPv6 addresses or CIDR ranges (`172.18.0.0/16,::1`). Tansu believes them, and nobody else, about two things: the visitor's address in `X-Forwarded-For`, used only to [count failed logins](#behind-a-reverse-proxy), and, when `TANSU_TRUSTED_HEADER` is set, the signed-in user. It compares the address of the connection itself, and drops the trusted header from every other address before any route sees it. List only the proxy: with the header on, any other client inside these ranges can sign in as anyone. |
| `TANSU_SETUP_CODE` | unset | 8 to 256 characters. While the instance has no administrator, setup asks for this code and refuses who does not have it. Set it when the address is public before you have opened it; use something random, such as the output of `openssl rand -hex 16`. Once setup is done it has no effect. |
| `TANSU_BACKUP_COPY_DIR` | unset | An absolute path outside `TANSU_DATA_DIR`: an existing folder, on another disk or a network share, that gets a copy of each scheduled and manual backup ([a second folder](#a-second-folder)). |
| `TANSU_SAFE_MODE` | `0` | `0` or `1`. With `1`, the server loads the core and the standard plugins only, lists third-party plugins as disabled without running their code, and shows admins a banner ([safe mode](plugin-api.md#safe-mode)). Use it for a plugin that breaks the server some time after its install; unset it and restart to leave. The supervisor sets it on its own when a plugin change and its rollback both fail to boot. |
| `TANSU_UPDATE_CHECK` | `true` | `true` or `false`. Once a day, and once at the first boot, the server fetches a static file that names the latest release, and Settings → Instance shows whether this version is behind it ([update check](#update-check)). `false` turns the fetch off. |

`npm run check:docs` fails when this table and the server disagree on which variables exist.

### Secrets in files

Every variable above also accepts a `_FILE` form for Docker secrets: `TANSU_PUBLIC_URL_FILE=/run/secrets/public_url` reads the file and uses its content as `TANSU_PUBLIC_URL`. One trailing newline (`\n` or `\r\n`) is removed; anything else in the file is kept as it is. Setting both `TANSU_X` and `TANSU_X_FILE` is an error, as is a file that cannot be read; neither message names the path.

## Behind a reverse proxy

Tansu allows 20 failed logins from one address (for IPv6, one /64) in 15 minutes. Behind a proxy (Caddy, nginx, Traefik, Cloudflare Tunnel) every visitor arrives from the proxy's address, so one stranger's failures would block everybody's next login. List the proxy in `TANSU_TRUSTED_PROXIES`, for example the Docker network it shares with Tansu, and each visitor is counted apart. If a login arrives through a proxy that is not listed, the log says so once, with the address to add.

The proxy has to add the visitor's address to `X-Forwarded-For`, or set it. Caddy and Traefik do so by default and Cloudflare does it before the tunnel; nginx needs `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. One that passes on the header a visitor sent, untouched, would let that visitor choose the address they are counted under; the limit of 5 failures per account holds in any case.

## Behind an authenticating proxy

A proxy that asks for its own login (Authelia, Cloudflare Access) also stops AI assistants, which have only their token. Let `/mcp` through without that login: Tansu refuses every request there without a valid [token](mcp.md), and ignores the trusted header on it.

## A lost password

An operator with a shell on the host resets any account's password from inside the container:

```bash
docker compose exec tansu node apps/server/dist/src/admin-main.js reset-password <username>
```

It prints a new random password once, signs that user out everywhere, revokes their API tokens and turns their second factor (TOTP) off, so the new password alone signs in. Possession of the host is the recovery factor ([security model](security-model.md)). After logging in, the user should change the password and turn TOTP on again, both in Settings → Account.

## Diagnostics

When something does not work, the diagnostics bundle holds what whoever helps you needs to know, in one JSON file. From a shell on the host, also when the server does not start:

```bash
docker compose exec -T tansu node apps/server/dist/src/admin-main.js diagnostics > diagnostics.json
```

If the container itself stops, because the configuration is refused, use `docker compose run --rm -T` in place of `docker compose exec -T`. An administrator reads and downloads the same bundle in Settings → Instance → Diagnostics (`GET /api/_tansu/diagnostics`), with the last 200 lines of the log.

It holds the versions of Tansu, Node and SQLite; which `TANSU_*` variables are set, without their values, and what is wrong with them; whether the database opens, and its size; how many backups there are; the plugins, why one is off, and which of their settings have a value, without the value; and the migrations applied, missing or changed. Of a log line it keeps the time, the level, the message and a few fields that name a part of Tansu. The words of an error, everything a plugin wrote about its data, and the messages of plugins that did not come with Tansu are replaced with `[left out]`.

No amount, description, merchant, account, user, address, path or secret is in it. It does name the plugins you installed. Read it before you share it: it is short.

## Update check

With `TANSU_UPDATE_CHECK` on (the default), the server runs a daily job at 04:00 in the instance's time zone, and once at the first boot, that fetches `https://tansuhq.github.io/tansu/versions.json` (provisional, [ADR 0015](adr/0015-privacy.md)):

```json
{ "latest": "0.4.0", "notes": "https://github.com/tansuhq/tansu/releases/tag/v0.4.0" }
```

The request is a plain `GET` with no query string, no cookie, no instance id and `User-Agent: tansu`, without a version; the comparison with this version happens on the server. The host of that file still sees the instance's IP address, as for any request. A failed fetch is logged as a warning and shown in Settings → Instance; it is tried again the next day. The job also appears in Settings → Plugins → Scheduled jobs, under `tansu`.

## Backups

Every backup is a `VACUUM INTO` copy of the database in `<TANSU_DATA_DIR>/backups`, named `tansu-<kind>-<UTC time>-<random>.sqlite`. There are three kinds:

- `scheduled`: off until an administrator turns it on, for every day, every week (on Monday) or every month (on the 1st), at 03:00 in the instance's time zone unless they choose another time. While on, it appears in Settings → Plugins → Scheduled jobs as `tansu/backup`. A schedule saved by a version that had only daily backups stays daily.
- `manual`: Settings → Backups → Back up now, or `POST /api/_tansu/backups`.
- `change`: taken before every plugin install, uninstall or purge, and before pending migrations run. A file named without a kind, from an older version, counts as `change`.

Retention runs after every scheduled or manual backup and after a schedule change. It keeps the newest `keep` scheduled backups (7 by default, 1 to 365) and the newest 10 of each other kind. While a plugin change waits for its restart, every `change` backup stays, since the supervisor may still need it. The newest backup of all is never deleted.

Settings → Backups (admin only) sets how often, the time and `keep`, which are stored as the core's setting `backups`. It also lists the backups and downloads any of them. The routes are `GET /api/_tansu/backups` (`{ backups, schedule, copy }`), `PUT /api/_tansu/backups/schedule` with `{ "every": "off" | "day" | "week" | "month", "time": "HH:MM", "keep": n }` (422 `validation` with `fields`), and `GET /api/_tansu/backups/<name>`, which streams the file as an attachment.

### A second folder

Backups are on the same volume as the database, so losing that disk loses both (AR-9). Set `TANSU_BACKUP_COPY_DIR` to a folder on another disk or a network share, and the server copies its backups there. In a compose file:

```yaml
    volumes:
      - tansu-data:/data
      - /mnt/nas/tansu:/backup-copies
    environment:
      TANSU_BACKUP_COPY_DIR: /backup-copies
```

- After each scheduled or manual backup, the server copies every one the folder lacks, so a share that was away for some days catches up. `change` backups stay in the data directory. While scheduled backups are off, the folder gets only the manual ones, so turn them on too.
- The folder keeps as many backups as the data directory does, by the same `keep`. Only files named as scheduled or manual backups are ever deleted there. Give each instance a folder of its own: two in one would delete each other's.
- A copy is written as `<name>.part` and renamed when complete, readable only by the user Tansu runs as.
- The folder must exist when the server starts and be writable by uid 1000, the image's user. Tansu does not create it. If a share is not mounted on the host, the host's empty folder gets the copies, and Tansu cannot tell.
- A copy that fails never fails the backup. Settings → Backups says when the folder last had every backup, and why the last copy failed; the log has `backup copy failed` with a reason (`missing`, `denied`, `full` or `failed`). A copy that takes over 10 seconds goes on in the background.

Without a second folder, copy `/data/backups` with the host's own tool. Each file there is a whole database and does not change once written.

**A backup holds everything the database holds, unencrypted, including the plugins' secrets** (AR-10): an API key, a service account's key. Whoever can read the second folder can read them. Keep it as private as the data directory, or use a disk or share that is encrypted. If a copy gets into the wrong hands, replace those keys at the services they open, and have every user change their password.

## Download and restore the database

Settings → Backups → Download the database (`GET /api/_tansu/database`, admin only) streams a fresh `VACUUM INTO` copy of the whole database, staged in `<TANSU_DATA_DIR>/tmp` and deleted once sent.

Restore replaces every piece of data, users included, with an uploaded file. In Settings → Backups the admin picks the file and ticks a confirmation; the page then sends it as the raw body of `POST /api/_tansu/restore` with `Content-Type: application/vnd.sqlite3`, up to 256 MiB. The server:

1. takes the installer's one-change slot (409 `change_pending` while a plugin change waits for its restart);
2. stages the upload in `<TANSU_DATA_DIR>/tmp` and checks it: SQLite's header (422 `not_sqlite`), `PRAGMA integrity_check` (422 `corrupt`), a `_tansu_migrations` table with the core's rows (422 `not_tansu`), and no migration that this version lacks (422 `newer_schema`) or ships with other contents (422 `incompatible`), for the core and every loaded plugin. An older file is accepted: its missing migrations apply at the next boot. Rows of plugins this instance does not run are accepted and listed as `unknownPlugins`; their tables stay unused;
3. takes a `change` backup of the current database (500 `backup_failed` stops here);
4. moves the upload to `<TANSU_DATA_DIR>/.restore.sqlite`, answers 202 `{ restarting, backup, unknownPlugins, pending }` and restarts.

The next boot renames `.restore.sqlite` over `tansu.sqlite`, removing the old WAL, before it opens the database. Sessions come from the restored file, so the admin signs in again with an account it holds. To undo a restore, restore the backup the 202 named.
