import { constants } from "node:fs";
import { open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  type BackupFile,
  backupsToCopy,
  backupsToPrune,
  type CopyFailure,
  type CopyRecord,
  type Database,
  parseBackupName,
  readBackupSchedule,
  readCopyRecord,
  writeCopyRecord,
} from "@tansuhq/core";
import { listBackups } from "./backups.ts";

// The second folder for backups (M9-07, ADR 0032): TANSU_BACKUP_COPY_DIR, on
// another disk or a network share, gets each scheduled and manual backup and
// keeps the same number of them. A copy never fails the backup it copies, and
// a slow folder never holds one up: the copy goes on in the background.

/** How long a backup waits for its copy, so that the page can show how it went. */
export const COPY_WAIT_MS = 10_000;

const PART = ".part";
const CHUNK = 1024 * 1024;

/** What the admin sees: how the last copies went, and whether one is going on. */
export type CopyStatus = CopyRecord & { running: boolean };

export type BackupCopier = {
  /** Copies what the folder lacks and prunes it; returns when done or after the wait, and never throws. */
  sync(): Promise<void>;
  status(): Promise<CopyStatus>;
  /** Waits for the copy going on, if any. */
  idle(): Promise<void>;
};

const FAILURES: Record<string, CopyFailure> = {
  ENOENT: "missing",
  ENOTDIR: "missing",
  EACCES: "denied",
  EPERM: "denied",
  EROFS: "denied",
  ERR_ACCESS_DENIED: "denied",
  ENOSPC: "full",
  EDQUOT: "full",
};

/** The reason a copy failed, from the error's code. */
export const copyFailure = (error: unknown): CopyFailure =>
  FAILURES[(error as NodeJS.ErrnoException | null)?.code ?? ""] ?? "failed";

// O_SYNC: each write reaches the disk before the next. Node refuses fsync
// under its permission model, which is how the server runs.
const WRITE = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_SYNC ?? 0);

/** Copies `from` to `to` whole or not at all: written as `<to>.part`, on the disk before it is renamed. */
export async function copyWhole(from: string, to: string): Promise<void> {
  const part = `${to}${PART}`;
  try {
    await using source = await open(from, "r");
    {
      await using target = await open(part, WRITE, 0o600);
      const buffer = new Uint8Array(CHUNK);
      for (;;) {
        const { bytesRead } = await source.read(buffer, 0, CHUNK);
        if (bytesRead === 0) break;
        await target.writeFile(buffer.subarray(0, bytesRead));
      }
    }
    await rename(part, to);
  } catch (error) {
    await rm(part, { force: true }).catch(() => {});
    throw error;
  }
}

/** The names in `dir` that a copy cut short left behind. */
const leftovers = (names: readonly string[]) =>
  names.filter((name) => name.endsWith(PART) && parseBackupName(name.slice(0, -PART.length)));

// Only the kinds that are copied are pruned: any other file there is someone else's.
const copied = (files: readonly BackupFile[]) => files.filter((file) => file.kind !== "change");

async function syncFolder(dir: string, copyDir: string, keep: number): Promise<number> {
  const names = await readdir(copyDir);
  for (const name of leftovers(names)) await rm(join(copyDir, name), { force: true });
  let count = 0;
  try {
    for (const file of backupsToCopy(listBackups(dir), listBackups(copyDir), keep)) {
      await copyWhole(join(dir, file.name), join(copyDir, file.name));
      count++;
    }
  } finally {
    // Also after a failure, so that keeping fewer backups frees a full folder.
    for (const name of backupsToPrune(copied(listBackups(copyDir)), keep, { changePending: false }))
      await rm(join(copyDir, name), { force: true });
  }
  return count;
}

export function createBackupCopier(options: {
  db: Database;
  /** Where the backups are. */
  dir: string;
  /** The second folder. */
  copyDir: string;
  log: (line: string) => void;
  waitMs?: number;
}): BackupCopier {
  const { db, dir, copyDir, log, waitMs = COPY_WAIT_MS } = options;
  let running = 0;
  let last: Promise<void> = Promise.resolve();

  async function run(): Promise<void> {
    try {
      const at = () => new Date().toISOString();
      try {
        const { keep } = await readBackupSchedule(db);
        const count = await syncFolder(dir, copyDir, keep);
        await writeCopyRecord(db, { copiedAt: at(), failed: null });
        log(JSON.stringify({ level: "info", message: "backups copied", count }));
      } catch (error) {
        const reason = copyFailure(error);
        log(JSON.stringify({ level: "warn", message: "backup copy failed", reason }));
        const { copiedAt } = await readCopyRecord(db);
        await writeCopyRecord(db, { copiedAt, failed: { at: at(), reason } });
      }
    } catch {
      // The database is closing: the next backup records how its copy went.
    } finally {
      running--;
    }
  }

  return {
    async sync() {
      running++;
      last = last.then(run);
      let timer: NodeJS.Timeout | undefined;
      const wait = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      });
      await Promise.race([last, wait]);
      clearTimeout(timer);
    },
    status: async () => ({ ...(await readCopyRecord(db)), running: running > 0 }),
    idle: () => last,
  };
}
