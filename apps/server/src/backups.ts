import { createReadStream, readdirSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import {
  type ApiEnv,
  type BackupFile,
  type BackupKind,
  backupCadence,
  backupsToPrune,
  checkBackupSchedule,
  type Database,
  type DatabaseAdapter,
  errorBody,
  newestFirst,
  parseBackupName,
  readBackupSchedule,
  requireRole,
  type Scheduler,
  writeBackupSchedule,
} from "@tansuhq/core";
import type { Hono } from "hono";
import type { BackupCopier } from "./backup-copy.ts";

// The file-system half of backups (M2-10): listing <data>/backups, taking
// one, pruning by the core's rules, and the admin's routes. The schedule is
// the core's job runner: one job, "tansu"/"backup", off
// until the admin turns it on.

export const BACKUP_JOB = { pluginId: "tansu", name: "backup" } as const;

/** The backups in `dir`, newest first; a file whose name no backup has is left out. */
export function listBackups(dir: string): BackupFile[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .flatMap((name) => {
      const parsed = parseBackupName(name);
      if (!parsed) return [];
      try {
        const stat = statSync(join(dir, name));
        return stat.isFile() ? [{ name, ...parsed, bytes: stat.size }] : [];
      } catch {
        return [];
      }
    })
    .sort(newestFirst);
}

export type BackupService = {
  /** Takes a backup of `kind`, then prunes; returns the new file. */
  take(kind: BackupKind): Promise<BackupFile>;
  /** Deletes what the retention rules no longer keep; returns the names. */
  prune(): Promise<string[]>;
};

export function createBackupService(options: {
  database: Pick<DatabaseAdapter, "backup" | "db">;
  dir: string;
  /** Whether a plugin change waits for its restart: its backup must stay. */
  changePending: () => boolean;
  log: (line: string) => void;
  /** The copies in a second folder; null when there is none. */
  copier?: BackupCopier | null;
}): BackupService {
  const { database, dir, log, copier = null } = options;
  const service: BackupService = {
    async take(kind) {
      const path = await database.backup(dir, kind);
      const name = basename(path);
      const { size } = statSync(path);
      await service.prune();
      await copier?.sync();
      const parsed = parseBackupName(name);
      return { name, kind, at: parsed?.at ?? new Date().toISOString(), bytes: size };
    },
    async prune() {
      const { keep } = await readBackupSchedule(database.db);
      const names = backupsToPrune(listBackups(dir), keep, { changePending: options.changePending() });
      for (const name of names) rmSync(join(dir, name), { force: true });
      if (names.length) log(JSON.stringify({ level: "info", message: "backups pruned", count: names.length }));
      return names;
    },
  };
  return service;
}

/**
 * The admin's backup routes: GET /_tansu/backups lists them with the
 * schedule and how the copies in the second folder went; POST takes one now; PUT /_tansu/backups/schedule `{ every, time, keep }`
 * stores the schedule and moves the job or switches it off; GET /_tansu/backups/<name>
 * downloads one.
 */
export function backupRoutes(
  api: Hono<ApiEnv>,
  options: {
    db: Database;
    dir: string;
    service: BackupService;
    copier?: BackupCopier | null;
    scheduler: Pick<Scheduler, "setCadence">;
  },
): void {
  const { db, dir, service, copier = null, scheduler } = options;
  api.get("/_tansu/backups", requireRole("admin"), async (c) =>
    c.json({
      backups: listBackups(dir),
      schedule: await readBackupSchedule(db),
      copy: copier ? await copier.status() : null,
    }),
  );
  api.post("/_tansu/backups", requireRole("admin"), async (c) => c.json({ backup: await service.take("manual") }, 201));
  api.put("/_tansu/backups/schedule", requireRole("admin"), async (c) => {
    const checked = checkBackupSchedule(await c.req.json().catch(() => null));
    if (!checked.ok)
      return c.json(
        {
          error: {
            code: "validation",
            message: "off, day, week or month, a time as HH:MM and a count from 1 to 365",
            fields: checked.fields,
          },
        },
        422,
      );
    await writeBackupSchedule(db, checked.schedule, new Date());
    await scheduler.setCadence(BACKUP_JOB.pluginId, BACKUP_JOB.name, backupCadence(checked.schedule));
    await service.prune();
    await copier?.sync();
    return c.json({ schedule: checked.schedule });
  });
  api.get("/_tansu/backups/:name", requireRole("admin"), (c) => {
    const name = c.req.param("name");
    const file = parseBackupName(name) ? listBackups(dir).find((backup) => backup.name === name) : undefined;
    if (!file) return c.json(errorBody("not_found", "no such backup"), 404);
    return new Response(Readable.toWeb(createReadStream(join(dir, name))) as ReadableStream, {
      headers: {
        "content-type": "application/vnd.sqlite3",
        "content-length": String(file.bytes),
        "content-disposition": `attachment; filename="${name}"`,
        "cache-control": "no-store",
      },
    });
  });
}
