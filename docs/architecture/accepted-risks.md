# Accepted risks

Conscious choices whose downside we know and accept for now. Each entry names the risk, why it is accepted, what limits it, and the **trigger** that reopens it. When a trigger fires, the entry leaves this file and becomes an issue labelled `needs-human` ([process](../process.md#backlog)).

Entry numbers are stable. An allowlisted dependency-audit advisory gets an entry here before it enters the allowlist (rule 22 in the [registry](rules-registry.md)).

## AR-1. Plugins run in-process with the core's privileges

- **Risk.** An installed plugin can read and write the whole database, make any network request the process can, and read `/data`. In the browser, a custom page runs with the shell's privileges. A malicious or compromised plugin, or a compromised dependency of one, exposes the household's finances.
- **Why accepted.** Isolation on the expected hardware costs memory per plugin or breaks npm compatibility ([ADR 0004](../adr/0004-trust-model.md)). The admin who installs a plugin is the person whose data it touches.
- **Limits.** Admin-only installs; the server runs under Node's permission model, so plugin code cannot start processes, load native addons or touch files outside the app and `/data` ([ADR 0029](../adr/0029-server-permission-profile.md)); the dialog says plainly what a plugin can do; unverified plugins carry a warning; no lifecycle scripts, no native code, exact versions with integrity hashes; a backup before every change; the CSP still blocks inline and cross-origin script.
- **Trigger.** A malicious package published under the `tansu-plugin` keyword; a compromised package in an ecosystem that installs plugins the same way (Homebridge's, for one); or the Node permission model gaining per-module scoping.

## AR-2. The database layer rests on two release candidates

- **Risk.** `node:sqlite` is at stability 1.2 (release candidate) in Node 26, and Drizzle's `node-sqlite` driver exists only in the 1.0 release candidates. An API change in either can break the storage layer on an upgrade.
- **Why accepted.** `node:sqlite` needs no native build on arm64, refuses integers beyond 2^53 instead of rounding them, and keeps `node --permission` without `--allow-addons` possible ([ADR 0021](../adr/0021-sqlite-driver.md)). Drizzle 0.x has no driver for it.
- **Limits.** Drizzle is pinned to an exact version; the database adapter is one module in `packages/adapter-node`; `better-sqlite3` behind the same Drizzle API is a measured fallback.
- **Trigger.** Drizzle 1.0 final ships (move the pin and rerun the S1 checks); a breaking change to `node:sqlite` in a Node 26 release; or a storage bug traced to either.

## AR-3. npm ships in the runtime image

- **Risk.** npm and its 118 bundled packages are attack surface in the production image, and npm runs with network access during an install.
- **Why accepted.** Runtime installs from the UI are a settled decision ([ADR 0002](../adr/0002-plugin-install.md)); npm already resolves, verifies integrity and caches ([ADR 0022](../adr/0022-runtime-plugin-install.md)). It is about 7% of the image.
- **Limits.** npm runs only when an admin acts, in the supervisor and never in the server, as the unprivileged `node` user, with `--ignore-scripts`, and only the installer's three exact calls ([ADR 0029](../adr/0029-server-permission-profile.md)); the result is scanned for native code; the lockfile pins integrity; rollback works offline.
- **Trigger.** A published npm vulnerability reachable through `npm install --ignore-scripts` from a registry package.

## AR-4. CI builds gitleaks and actionlint from source with the runner's Go

- **Risk.** The secret scan and actionlint use the Go toolchain preinstalled on GitHub's runner image, and `GOTOOLCHAIN=auto` may download a newer one. A compromised runner image would compromise these checks.
- **Why accepted.** `go install module@version` verifies the module against Go's public checksum database, with no third-party action in the path. The runner image is already trusted by every job.
- **Limits.** Versions are pinned; both jobs have read-only permissions and no secrets.
- **Trigger.** Either tool publishing a signed release that a workflow can verify with a pinned key, or a runner image without Go.

## AR-5. The agent hooks are heuristic

- **Risk.** The Claude Code hooks parse shell commands with a tokenizer, not a shell. A command built at run time (`eval`, a variable holding `main`, a script file) can slip past the main-branch, merge or drizzle guards.
- **Why accepted.** The hooks exist to stop mistakes, not an adversary. The control is the ruleset on `main`, which applies to everyone ([process](../process.md#claude-code-hooks)).
- **Limits.** The guards fail closed on unreadable input and API errors; their tests cover quoting, subshells, chained commands, refspec forms and global git options.
- **Trigger.** The ruleset on `main` is missing or weakened, or a hook is bypassed in practice.

## AR-6. Required checks run on every PR

- **Risk.** Every PR, a docs-only one included, runs every required job: CI minutes and wait time grow with the job count.
- **Why accepted.** GitHub treats a required check skipped by a path filter as passed, so a path filter on a required job opens a gap.
- **Limits.** Jobs cancel superseded runs; the cheap ones take seconds. Only `actionlint`, which is not required, is path-filtered.
- **Trigger.** The median PR wait for required checks passes ten minutes; then split each heavy job into a cheap always-run gate and a filtered worker.

## AR-7. The DCO check skips GitHub App authors by address

- **Risk.** The DCO check skips commits whose author address ends in `[bot]@users.noreply.github.com`. Anyone can set that address as a commit author, so a contributor could skip the sign-off.
- **Why accepted.** Dependabot signs off with a different address than the one it commits with, so its PRs would fail the check otherwise. A forged author address is visible in the PR.
- **Limits.** The skip matches GitHub's app address format only; reviewers see the author on every commit.
- **Trigger.** The first PR from a fork that contains a commit with an app-style author address. Then verify through the API that the author is a GitHub App.

## AR-8. The update check reveals the instance's IP address

- **Risk.** Fetching the version manifest tells its host (provisionally the organisation's GitHub Pages) that an instance exists at an address.
- **Why accepted.** Users need to learn about security releases. The request carries nothing else ([ADR 0015](../adr/0015-privacy.md)).
- **Limits.** `TANSU_UPDATE_CHECK=false` turns it off, and the docs say what the host sees.
- **Trigger.** A user report that the check is unwanted by default in a deployment context we support (for example a managed host).

## AR-9. Backups live on the same volume as the database, unless a second folder is set

- **Risk.** A lost or corrupted disk takes the database and its backups together.
- **Why accepted.** The backup before every change protects against Tansu's own failures (a bad migration, a broken plugin), which are the ones Tansu causes. Scheduled backups are off by default, by the maintainer's choice of 2026-12-24: on the same disk they add little, and how often is the owner's call. Only the operator knows where another disk is, so nothing can be on by default. A cloud target needs credentials and a client per provider ([ADR 0032](../adr/0032-second-folder-for-backups.md)).
- **Limits.** `TANSU_BACKUP_COPY_DIR` copies each scheduled and manual backup to a second folder ([operations](../operations.md#a-second-folder)). Settings → Backups says whether scheduled backups are on. Without a second folder, it says that the disk is shared; with it, when the folder last had every backup and why a copy failed.
- **Trigger.** A user who set the folder and still lost data, or several asking for a target that no mounted folder covers.

## AR-10. Plugin secrets are stored unencrypted

- **Risk.** Settings marked `x-tansu-secret` (an API key, a service-account key) sit in plain text in `/data/tansu.sqlite` and in every backup. Anyone who copies the volume or a backup gets them.
- **Why accepted.** The key to encrypt them would live on the same volume or in an environment variable the same person controls, so encryption would protect against little; and the database already holds the financial data those secrets give access to. Encryption is cryptography, which needs a human design review ([plugin API](../plugin-api.md#configuration)).
- **Limits.** Secrets are write-only through the API and replaced with `[secret]` in every log line the server writes ([plugin API](../plugin-api.md#configuration)); they are redacted from the diagnostics bundle. The database download, every backup and its copy in a second folder still hold them; the copies are readable only by the user Tansu runs as, and the docs say what they hold and what to do if one leaks.
- **Looked at again** on 2026-12-23, when backups could first leave the volume (AR-9). Nothing changed in the reason: a copy without its key would be useless after the disk with the key is lost, so the key would have to travel with it or be kept by the user, who would then need it to restore.
- **Trigger.** A user asks to share a backup for support, or for encrypted copies with a passphrase they keep.

## AR-11. yahoo-prices reads an undocumented endpoint that Yahoo's terms do not open to it

- **Risk.** Yahoo's terms of service refuse collecting its data by automated means without prior permission, and the endpoint has no documentation or promise of stability. A user who turns the plugin on may be blocked, and prices can stop from one day to the next.
- **Why accepted.** There is no free, documented source of daily closes for every exchange a user may need. The maintainer decided on 2026-12-23 to ship the plugin switched off rather than leave it out.
- **Limits.** No request is made until an admin reads the notice in the settings and turns it on. Requests carry the symbols only, under an honest user agent. The cache answers when Yahoo does not (rule 28), and `investments` works with prices entered by hand.
- **Trigger.** Yahoo objects or changes its terms, a documented source with free daily closes appears, or a user reports a block.
