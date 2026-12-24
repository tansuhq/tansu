import type { CheckedCadence } from "@tansuhq/sdk";
import { and, eq } from "drizzle-orm";
import type { Database } from "./database.ts";
import { settings } from "./settings/schema.ts";
import { CORE_SETTINGS_OWNER } from "./setup.ts";

// Backups (M2-10, ADR 0006): `VACUUM INTO` snapshots in <data>/backups, of
// three kinds told apart by name. Scheduled ones are off until the admin turns them
// on, by the day, week or month, and keep the admin's count; manual and pre-change ones (install,
// uninstall, migration, purge) keep the newest KEEP_OTHER each. Pruning
// never removes the newest backup, nor a pre-change one while a plugin
// change waits for its restart. The file system half is the platform's.

export const BACKUP_KINDS = ["scheduled", "manual", "change"] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

/** A backup file as the admin sees it. */
export type BackupFile = { name: string; kind: BackupKind; at: string; bytes: number };

/** How many manual and how many pre-change backups are kept. */
export const KEEP_OTHER = 10;

// 20261215T193012345Z: sortable, and safe in a file name on every platform.
const stamp = (at: Date) => at.toISOString().replace(/[-:.]/g, "");
const NAME = /^tansu-(?:(scheduled|manual|change)-)?(\d{8}T\d{9}Z)-([0-9a-f]{8})\.sqlite$/;

/** The file name of a new backup; `suffix` (8 hex digits) keeps two at one instant apart. */
export function backupFileName(kind: BackupKind, at: Date, suffix: string): string {
  return `tansu-${kind}-${stamp(at)}-${suffix}.sqlite`;
}

/**
 * The kind and time a backup file's name records, or null for a name no
 * backup has. Names from before M2-10 carry no kind: they were all taken
 * before a change.
 */
export function parseBackupName(name: string): { kind: BackupKind; at: string } | null {
  const match = NAME.exec(name);
  if (!match) return null;
  const [, kind = "change", s = ""] = match;
  const at = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}.${s.slice(15, 18)}Z`;
  return Number.isNaN(Date.parse(at)) ? null : { kind: kind as BackupKind, at };
}

export const BACKUP_FREQUENCIES = ["off", "day", "week", "month"] as const;
export type BackupFrequency = (typeof BACKUP_FREQUENCIES)[number];

/**
 * The admin's schedule: how often, if at all, at what time in the instance's
 * time zone, and how many scheduled backups stay.
 */
export type BackupSchedule = { every: BackupFrequency; time: string; keep: number };

export const DEFAULT_BACKUP_SCHEDULE: BackupSchedule = { every: "off", time: "03:00", keep: 7 };
export const MAX_KEEP = 365;

/** When the schedule's job runs: a weekly one on Monday, a monthly one on the 1st; null when it is off. */
export function backupCadence({ every, time: at }: BackupSchedule): CheckedCadence | null {
  switch (every) {
    case "off":
      return null;
    case "day":
      return { every, at };
    case "week":
      return { every, weekday: 1, at };
    case "month":
      return { every, day: 1, at };
  }
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const SCHEDULE_KEY = "backups";

/** Checks a schedule from a request: field errors, or the schedule. */
export function checkBackupSchedule(
  value: unknown,
): { ok: true; schedule: BackupSchedule } | { ok: false; fields: Partial<Record<keyof BackupSchedule, string>> } {
  const { every, time, keep } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const fields: Partial<Record<keyof BackupSchedule, string>> = {};
  if (!BACKUP_FREQUENCIES.includes(every as BackupFrequency)) fields.every = "invalid";
  if (typeof time !== "string" || !TIME.test(time)) fields.time = "invalid";
  if (typeof keep !== "number" || !Number.isInteger(keep) || keep < 1 || keep > MAX_KEEP) fields.keep = "invalid";
  if (Object.keys(fields).length) return { ok: false, fields };
  return { ok: true, schedule: { every: every as BackupFrequency, time: time as string, keep: keep as number } };
}

async function readSetting(db: Database, key: string): Promise<unknown> {
  const row = await db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.owner, CORE_SETTINGS_OWNER), eq(settings.key, key)))
    .get();
  // _tansu_settings holds valid JSON only (a CHECK constraint).
  return row ? JSON.parse(row.value) : undefined;
}

async function writeSetting(db: Database, key: string, content: unknown, at: Date): Promise<void> {
  const value = JSON.stringify(content);
  const updatedAt = at.toISOString();
  await db
    .insert(settings)
    .values({ owner: CORE_SETTINGS_OWNER, key, value, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } });
}

/**
 * The stored schedule; the default when there is none or it no longer checks
 * (as M2-26 reads settings). One saved before there was a choice of how often
 * was daily, and stays so.
 */
export async function readBackupSchedule(db: Database): Promise<BackupSchedule> {
  const checked = checkBackupSchedule({
    every: "day",
    ...((await readSetting(db, SCHEDULE_KEY)) as object | undefined),
  });
  return checked.ok ? checked.schedule : DEFAULT_BACKUP_SCHEDULE;
}

export const writeBackupSchedule = (db: Database, schedule: BackupSchedule, at: Date): Promise<void> =>
  writeSetting(db, SCHEDULE_KEY, schedule, at);

/** Newest first; the name breaks a tie, so the order is stable. */
export const newestFirst = (a: BackupFile, b: BackupFile) => b.at.localeCompare(a.at) || b.name.localeCompare(a.name);

/**
 * The backups to delete: beyond `keep` scheduled ones and KEEP_OTHER of each
 * other kind, never the newest of all, and no pre-change backup while
 * `changePending`.
 */
export function backupsToPrune(
  files: readonly BackupFile[],
  keep: number,
  options: { changePending: boolean },
): string[] {
  const sorted = [...files].sort(newestFirst);
  const newest = sorted[0]?.name;
  const limit: Record<BackupKind, number> = {
    scheduled: keep,
    manual: KEEP_OTHER,
    change: options.changePending ? Number.POSITIVE_INFINITY : KEEP_OTHER,
  };
  const seen: Record<BackupKind, number> = { scheduled: 0, manual: 0, change: 0 };
  const prune: string[] = [];
  for (const file of sorted) {
    seen[file.kind]++;
    if (seen[file.kind] > limit[file.kind] && file.name !== newest) prune.push(file.name);
  }
  return prune;
}

/**
 * The backups the second folder lacks (M9-07), oldest first: scheduled and
 * manual ones, and only those its own retention would keep, so that none is
 * copied to be deleted at once.
 */
export function backupsToCopy(files: readonly BackupFile[], there: readonly BackupFile[], keep: number): BackupFile[] {
  const present = new Set(there.map((file) => file.name));
  const missing = files.filter((file) => file.kind !== "change" && !present.has(file.name));
  const all = [...there.filter((file) => file.kind !== "change"), ...missing];
  const pruned = new Set(backupsToPrune(all, keep, { changePending: false }));
  return missing.filter((file) => !pruned.has(file.name)).sort((a, b) => newestFirst(b, a));
}

export const COPY_FAILURES = ["missing", "denied", "full", "failed"] as const;
/** Why the last copy to the second folder failed: not there, not writable, full, or anything else. */
export type CopyFailure = (typeof COPY_FAILURES)[number];
/** When the second folder last held every backup it should, and how the copy failed since. */
export type CopyRecord = { copiedAt: string | null; failed: { at: string; reason: CopyFailure } | null };

const COPY_KEY = "backup-copy";

export async function readCopyRecord(db: Database): Promise<CopyRecord> {
  return ((await readSetting(db, COPY_KEY)) as CopyRecord | undefined) ?? { copiedAt: null, failed: null };
}

export const writeCopyRecord = (db: Database, record: CopyRecord): Promise<void> =>
  writeSetting(db, COPY_KEY, record, new Date());
