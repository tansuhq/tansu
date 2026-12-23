# 0032. The server may also write to one folder for copies of its backups

- Status: accepted
- Source: issue #349, the trigger of accepted risk AR-9; the maintainer accepts it by merging. Adds one grant to [0029](0029-server-permission-profile.md), which otherwise stands
- Date: 2026-12-23

## Context

Backups live in `<data>/backups`, on the disk they should protect against losing (AR-9). Tansu's docs asked the user to copy them elsewhere, and nothing told whether that happened. [ADR 0029](0029-server-permission-profile.md) lets the server write inside `<data>` only, so a second folder needs a decision.

## Decision

`TANSU_BACKUP_COPY_DIR`, unset by default, names one more folder, which the operator mounts from another disk or a network share. When it is set, the supervisor adds `--allow-fs-read=<copies> --allow-fs-write=<copies>` to the profile of ADR 0029. The folder must be outside `<data>` and not a parent of it, or the server does not start.

Each scheduled and manual backup is copied there, and the folder keeps as many as `<data>/backups` does. Tansu never creates the folder: if a disk is not mounted, a folder made in its place would fill the container instead.

## Alternatives rejected

- **A cloud target** (S3, WebDAV, a drive). Each needs credentials, a client and its own failures, stored next to the data. Tools such as `restic` and `rclone` do it better, on either folder.
- **The supervisor copies**, so that the profile stays as it is. The copying needs the retention rules and a place to record how it went, both in the server's database, and it would put more work in the one process that must not fail.
- **Backups written to the second folder only.** A plugin change and a restore need their backup at hand while the share may be away.

## Consequences

- Plugin code runs in the server, so it can read, change and delete the copies too. The copies protect against a lost disk, not against a hostile plugin (AR-1). Whoever wants that keeps versions on the other side of the share.
- Whatever else is in that folder is open to plugin code in the same way, so it should be a folder of its own.
- Copies hold secrets unencrypted, as the backups do (AR-10), and now lie on a second disk.
