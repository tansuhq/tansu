# Security model

What Tansu protects, from whom, and how. The policy for reporting a vulnerability is in [SECURITY.md](../SECURITY.md); the trade-offs we accept are in [accepted-risks.md](architecture/accepted-risks.md).

> Status: in force. Every change to authentication, sessions, tokens, hashing or the plugin pipeline needs a human merge ([process](process.md#areas-that-need-a-human-merge)), and so does a change to this document's controls.

## What we protect

1. **The household's financial data**: the database, its backups and exports.
2. **Credentials**: passwords, passkeys, TOTP secrets, API tokens, and plugin secrets such as a service-account key.
3. **The instance's integrity**: which code runs in it, and who can change its data.

## Who is who

| Actor | Trust |
|---|---|
| Admin | Full trust inside the instance: users, plugins, settings, backups. |
| Editor | Enters and edits data. Cannot install plugins, manage users or read secrets. |
| Viewer | Reads. |
| API token holder (MCP client, script) | Read-only, with the token owner's view of the data. |
| Authenticating proxy | Trusted to name the user, only in trusted-header mode and only from the configured CIDRs. |
| An installed plugin | Trusted code with the core's privileges ([ADR 0004](adr/0004-trust-model.md)). |
| A plugin not yet installed, its author, the npm registry | Untrusted. |
| Upstream data (price feeds, spreadsheets, CSV files) | Untrusted input. |
| Anyone else who can reach the port | Untrusted. |

## In scope and out of scope

**In scope**, so a report is a vulnerability:

- reaching data or actions beyond your role, or without logging in;
- installing, upgrading or enabling a plugin without being an admin;
- making the installer run a lifecycle script or accept native code;
- getting the supervisor to run an npm call the installer does not make, or code in the server process to start a process, load a native addon, or read or write outside what [ADR 0029](adr/0029-server-permission-profile.md) and [ADR 0032](adr/0032-second-folder-for-backups.md) grant;
- getting script to run in the shell from data (a category name, a sheet cell, a CSV field, a price feed) or from a declarative spec;
- forging a write from another origin;
- setting the trusted header from outside the configured CIDRs;
- recovering a password, token or secret from what the API, logs or diagnostics expose;
- any data leaving the instance that the user did not configure.

**Out of scope:** what an installed plugin does with the privileges the admin granted it (AR-1); attacks that need the host or the `/data` volume; a misconfigured reverse proxy; denial of service by an authenticated admin.

## Controls

### Authentication and sessions

- Passwords hashed with argon2id (`node:crypto`), at or above OWASP's minimum (19 MiB memory, 2 iterations, parallelism 1), behind an adapter so the Workers target can supply its own ([ADR 0011](adr/0011-users-and-auth.md)).
- **Passkeys** (WebAuthn) sign in without a password. A signed-in user registers, names, lists and removes them under `/api/_tansu/passkeys` (at most 20 per account); the login page signs in with any discoverable passkey of the site, and a valid assertion starts the same session a password does. The relying party is `TANSU_PUBLIC_URL`: its host is the rp id and its origin the only accepted origin, so passkeys are off without it, and off for plain http other than `localhost` or for an IP address, where browsers refuse WebAuthn. Registration and sign-in require user verification; attestation is `none`, so Tansu does not check which authenticator made the key. Each ceremony's challenge is random, stored as a hash, bound to its purpose (and, for a registration, to the user), deleted on first use and good for 5 minutes. Sign-in checks the signature, origin, rp id, user handle and that the signature counter went up. Passkey failures count against the same per-account and per-address login limits as passwords, a client locked out by address gets no new challenge, and one address gets at most 60 sign-in challenges in 15 minutes until it signs in (10,000 may wait at once in all). A disabled account is told so only after a valid assertion.
- **TOTP** (RFC 6238: HMAC-SHA-1, 6 digits, 30-second steps) is an optional second factor after the password. A user enrols under `/api/_tansu/totp` with a 160-bit secret shown as a QR code, turns it on with a valid code, and gets ten single-use recovery codes (50 bits each, stored as SHA-256 hashes) shown once. With TOTP on, a correct password makes no session: it returns a ticket (random, stored hashed, good for 5 minutes) for `/api/_tansu/login/totp`, which takes a code or a recovery code and starts the session. Codes are accepted one step either side of the server's clock, and never for a step at or before the last one used, so a code cannot be replayed. Wrong codes count against the same per-account and per-address login limits, and the password step's failure count is only taken back when the code step succeeds. Turning TOTP off takes a valid code or recovery code. The secret sits in the database like other secrets (AR-10). A passkey sign-in skips TOTP: a passkey with user verification is already two factors.
- Passwords for new accounts and password changes are 15 to 1024 characters (NIST SP 800-63B's minimum for a password used alone).
- **A user changes their own password** in Settings → Account (`POST /api/_tansu/password`) with the current one, so that a session left open is not enough; a wrong one counts against the account's login limit. The change ends every other session, every API token and every unused invite of that account, and gives the caller a new session. Passkeys stay.
- Login rate-limited per account and per client address: 5 failures per account and 20 per address within 15 minutes block further attempts until the window ends. The address is the connection's, or, when that is a proxy listed in `TANSU_TRUSTED_PROXIES`, the last one in `X-Forwarded-For` that is not itself such a proxy ([operations](operations.md#behind-a-reverse-proxy)). An IPv6 client is counted by its /64, the least a provider hands out. An unknown username is limited the same way, and failures answer the same message whether the account exists or not.
- Session cookies: random 256-bit ids stored hashed, `HttpOnly`, `SameSite=Lax`, `Secure` and the `__Host-` prefix when `TANSU_PUBLIC_URL` is https. Sessions expire after 7 days without a request and 30 days after login whatever the activity, and a password change revokes every session, API token and unused invite of the account.
- **Trusted-header mode** is off by default ([operations](operations.md#configuration)). When on, the header is honoured only from a connection whose own peer address (never `X-Forwarded-For`) is inside `TANSU_TRUSTED_PROXIES`, and deleted from any other request before routing, so no route, a plugin's included, can read a spoofed value. It must name an existing, enabled user (matched like a login, ignoring ASCII case) or the request answers `401 unknown_user`; it never creates a user. From a trusted proxy it takes precedence over a session cookie, so signing out in Tansu has no lasting effect: signing out is the proxy's job. The write guard still applies to writes. Settings → Instance shows the effective configuration to admins.
- **Admins manage accounts** under `/api/_tansu/users`: list, invite, change a role, disable and enable. An invite is a link carrying a random 256-bit token, stored as a hash, valid for 7 days and once; the invitee picks a username and a password and is signed in. A role change or a disable revokes every session of that account, and withdraws the unused invites of an admin who stops being one; the last enabled admin cannot be demoted or disabled. A disabled account cannot log in; it is told so only after the right password.
- **API tokens** open `/mcp` for an AI assistant and nothing under `/api`, where only a session counts: an admin's reads there include the backups. Any role makes its own in Settings → Account (`/api/_tansu/tokens`, at most 20 per account), named, for 30, 90 or 365 days or until revoked. A token is `tansu_` and 256 random bits, shown once and stored as a hash, with the scope `mcp:read` and the time of its last use. It has its owner's role as it is at each request, and stops when it expires, is revoked, or while the owner is disabled.
- A lost password is reset with a command inside the container ([operations](operations.md#a-lost-password)), which also turns the second factor off, signs the user out and revokes their API tokens: possession of the host is the recovery factor.
- **First boot.** Until an admin exists, `/setup` (public, like the login page) creates one together with the instance settings, and signs that admin in. The insert carries its own `NOT EXISTS` guard, so concurrent setups create one admin; once an admin exists the endpoint answers `409` before reading the request. Whoever reaches a fresh instance first becomes its admin: expose it only after setup, or set `TANSU_SETUP_CODE`: setup then refuses who does not send it, before looking at anything else, and counts wrong codes in the same per-address limit as failed logins.

### Requests

- **Writes** (any method but `GET`/`HEAD`) require `Content-Type: application/json`, and `Sec-Fetch-Site: same-origin` when the browser sends the header. Together with `SameSite=Lax` cookies, this stops cross-site form posts and simple requests. One route takes a file as its raw body instead: `POST /api/_tansu/restore` (admin only) accepts `Content-Type: application/vnd.sqlite3`, up to 256 MiB. That type is not one a form or a simple request can send, so a cross-site page still needs a CORS preflight, which Tansu never grants. Request bodies are limited to 1 MiB, except that upload and `POST /api/_tansu/import` (a plugin's JSON export, admin only, 64 MiB).
- **Authorisation** is checked by the core before a plugin's route runs; plugin routes default to `viewer` for reads and `editor` for writes ([plugin API](plugin-api.md#routes)).
- **Request bodies** above 1 MiB are refused with `413` before any handler reads them.
- **Optimistic concurrency** on editable rows (`409` on a stale `version`) stops lost updates.
- **Errors** answer JSON without stack traces or upstream error bodies; detail goes to the log.

### The browser

- A strict CSP, served by the server and checked by a test: `default-src 'self'`; `script-src 'self'` plus the hash of the inline import map and of the theme bootstrap script; `object-src 'none'`; `base-uri 'none'`; `frame-ancestors 'none'`; `form-action 'self'`; `connect-src 'self'`. Styles allow inline attributes because Radix and the chart renderer position elements with them.
- Plugin bundles, fonts and assets are served same-origin at `/plugins/<id>/<version>/…` from a ready plugin's package, without a session, like the shell's own bundle: only the running version answers, and a path that leaves the package directory, through `..` or a link, is a 404.
- The shell's service worker never answers `/api`, the probes or a write, so no response that carries user data is cached in the browser; it caches only the shell's build and plugins' assets ([declarative spec](ui/declarative-spec.md#installing-the-shell)).
- Declarative specs carry no HTML or script; data strings render as text ([declarative spec](ui/declarative-spec.md#principles)).
- Theme CSS is limited to custom properties and `@font-face` with local fonts, so a theme cannot read the page through selectors or send it out through `url()` ([theming](theming.md#theme-plugins)); the installer refuses a theme that breaks this, with the same check as `tansu theme check`. A custom page's stylesheet (`ui.css`) is held to the same limits, with every rule nested under the plugin's own `[data-tansu-plugin]` scope and no literal colour; the installer refuses one that fails `checkPageCss` ([ADR 0028](adr/0028-custom-page-styles.md)).
- `Cross-Origin-Opener-Policy: same-origin`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, and a `Permissions-Policy` that turns off what Tansu does not use.

### Plugins and the supply chain

- Install is admin-only; the dialog states that a plugin gets full access to the data; unverified plugins carry a warning; `verified.json` changes need a human merge.
- The server runs under Node's permission model ([ADR 0029](adr/0029-server-permission-profile.md)): it can read the app and `TANSU_DATA_DIR`, write `TANSU_DATA_DIR`, read and write the second folder for backups when one is set ([ADR 0032](adr/0032-second-folder-for-backups.md)), use the network, and cannot start a process, load a native addon or start a worker thread. Plugin code runs in it and gets the same profile. npm runs in the supervisor, which accepts only the installer's three exact calls.
- `npm install --ignore-scripts` of an exact version, a scan that rejects native code, `tansu theme check` on a theme, `checkPageCss` on a custom page's stylesheet, a lockfile with integrity hashes, a backup, and an offline rollback ([ADR 0022](adr/0022-runtime-plugin-install.md)).
- The project's own supply chain: every GitHub Action pinned by SHA (rule 8), minimal workflow permissions, a secret scan on every PR (rule 7), Dependabot with a 7-day cooldown, a dependency audit with an allowlist that needs an accepted-risk entry (rule 22), npm publishing through trusted publishing (OIDC) with no long-lived token, and release images built in CI.

### Data leaving the instance

- No telemetry ([ADR 0015](adr/0015-privacy.md)). Outbound traffic comes from installed plugins and from the update check, which sends nothing and can be turned off.
- Logs never contain amounts, descriptions, merchant or account names (rule 29).
- The diagnostics bundle ([operations](operations.md#diagnostics)) picks what goes in instead of cleaning what is there ([`diagnostics.ts`](../apps/server/src/diagnostics.ts)): it reads no row of a plugin's table, no user and no setting's value, and keeps a listed few fields of each log line. A test puts an invented value of every field class through tables, settings, log, errors, users and environment, and finds none in the bundle. The route is for administrators; the issue template asks for the bundle and forbids real data.
- **Signing in to Google.** `google-sheets` uses a service account's key, which is a secret setting (AR-10): it signs an assertion that goes only to `oauth2.googleapis.com`, whatever the key file says, for a token that can read and not write; the token that writes is asked for only where a copy is on. The account reaches only the sheets shared with its address.
- **The script in a sheet** ([ADR 0025](adr/0025-google-auth-without-gcp.md)). The other way to read one is a script the user publishes at a public Google address. It answers only to a request whose body has the secret Tansu made for that spreadsheet, holds the secret's SHA-256 and not the secret, and never writes. Tansu calls only `https://script.google.com/macros/s/<id>/exec`, and follows one redirect, only to `script.googleusercontent.com`, without the secret. The secrets are in the plugin's table, unencrypted as AR-10 says; no route, export or log line shows one.
- **Writing to a sheet.** The `google-sheets` plugin writes only to a spreadsheet the user asked for a copy in, and there only to tabs it added, known by the number it chose for each and protected so that its account alone edits them; the sheet's owner still can, so it checks for a formula first and writes nothing when it finds one.
- **Formula injection.** Mirror-out writes cells as raw values, never as formulas, and CSV exports prefix a cell starting with `=`, `+`, `-` or `@` so a spreadsheet does not evaluate it.

### MCP

`/mcp` requires an API token in the `Authorization` header, exposes read-only tools only, and returns the same data the UI shows ([ADR 0018](adr/0018-mcp.md), [connecting an assistant](mcp.md)). A session cookie and the trusted header open nothing there, so no other site can use a signed-in browser; a request whose `Origin` is not Tansu's own is refused. Bodies are limited to 1 MiB and a tool to 60 seconds. The log names a tool that failed and the kind of error, never its input or its message. Tool output contains user-entered text, such as merchant names, that a language model may read as instructions; Tansu cannot prevent that in the client, so tool descriptions state that their output is data. The raw tables (`tansu_tables`, `tansu_table`) are what each plugin gives to the export: no setting, secret or table of the core is among them.

### Data at rest

The database, backups and exports are plain files on the `/data` volume, readable by whoever controls the host. Tansu does not encrypt them: disk encryption belongs to the host, and a key stored next to the data would protect nothing (AR-10). With `TANSU_BACKUP_COPY_DIR`, copies of the backups lie in a second folder too, unencrypted and readable only by the user Tansu runs as, where the disk or share honours that.
