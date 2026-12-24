import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, readMigrations } from "@tansuhq/adapter-node";
import {
  type BackupFile,
  type BackupSchedule,
  backupCadence,
  backupFileName,
  backupsToPrune,
  CORE_MIGRATIONS_OWNER,
  checkBackupSchedule,
  createUser,
  DEFAULT_BACKUP_SCHEDULE,
  KEEP_OTHER,
  type PasswordHasher,
  parseBackupName,
  readBackupSchedule,
  runMigrations,
  writeBackupSchedule,
} from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { createBackupService, listBackups } from "../src/backups.ts";
import { type Booted, boot, coreMigrationsDir } from "../src/boot.ts";
import { writePendingChange } from "../src/plugin-tree.ts";

// Backups (M2-10): names by kind, retention, the daily job's service, and
// the admin's routes.

const DAY = 86_400_000;
const at = (day: number, hour = 3) => new Date(Date.UTC(2026, 0, 1) + day * DAY + hour * 3_600_000);
const file = (kind: BackupFile["kind"], date: Date, n = 0): BackupFile => ({
  name: backupFileName(kind, date, n.toString(16).padStart(8, "0")),
  kind,
  at: date.toISOString(),
  bytes: 4096,
});

describe("backup names", () => {
  it("carry the kind and the time, and an old name reads as a pre-change backup", () => {
    const name = backupFileName("scheduled", new Date("2026-12-15T19:30:12.345Z"), "0a1b2c3d");
    expect(name).toBe("tansu-scheduled-20261215T193012345Z-0a1b2c3d.sqlite");
    expect(parseBackupName(name)).toEqual({ kind: "scheduled", at: "2026-12-15T19:30:12.345Z" });
    expect(parseBackupName("tansu-20261215T193012345Z-0a1b2c3d.sqlite")).toEqual({
      kind: "change",
      at: "2026-12-15T19:30:12.345Z",
    });
    for (const bad of [
      "tansu.sqlite",
      "../tansu-manual-20261215T193012345Z-0a1b2c3d.sqlite",
      "tansu-weekly-20261215T193012345Z-0a1b2c3d.sqlite",
      "tansu-manual-20261315T193012345Z-0a1b2c3d.sqlite",
      "tansu-manual-20261215T193012345Z-0A1B2C3D.sqlite",
    ])
      expect(parseBackupName(bad), bad).toBeNull();
  });
});

describe("retention", () => {
  it("keeps the admin's count of daily backups over many days, and its own rule for the others", () => {
    // Sixty days of daily backups, a manual one every third day, a pre-change one every fourth.
    let files: BackupFile[] = [];
    const keep = 7;
    for (let day = 0; day < 60; day++) {
      files.push(file("scheduled", at(day)));
      if (day % 3 === 0) files.push(file("manual", at(day, 12)));
      if (day % 4 === 0) files.push(file("change", at(day, 15)));
      const prune = new Set(backupsToPrune(files, keep, { changePending: false }));
      files = files.filter((f) => !prune.has(f.name));
    }
    const count = (kind: BackupFile["kind"]) => files.filter((f) => f.kind === kind);
    expect(count("scheduled").map((f) => f.at)).toEqual(
      Array.from({ length: keep }, (_, i) => at(53 + i).toISOString()),
    );
    expect(count("manual")).toHaveLength(KEEP_OTHER);
    expect(count("change")).toHaveLength(KEEP_OTHER);
    expect(count("change")[0]?.at).toBe(at(20, 15).toISOString());
  });

  it("never removes the newest backup, nor a pre-change one while a change waits", () => {
    const old = Array.from({ length: 12 }, (_, i) => file("change", at(i)));
    const newest = file("change", at(1, 1), 99);
    // keep 1: the newest overall is a change backup, beyond the scheduled kind's count.
    expect(backupsToPrune([...old], 1, { changePending: true })).toEqual([]);
    expect(backupsToPrune([...old], 1, { changePending: false })).toEqual([old[1]?.name, old[0]?.name]);
    const scheduled = [file("scheduled", at(30)), file("scheduled", at(29))];
    expect(backupsToPrune(scheduled, 1, { changePending: false })).toEqual([scheduled[1]?.name]);
    expect(backupsToPrune([newest], 1, { changePending: false })).toEqual([]);
    expect(backupsToPrune([], 1, { changePending: false })).toEqual([]);
  });
});

describe("the schedule", () => {
  it("is off until chosen, and names the job's cadence", () => {
    expect(DEFAULT_BACKUP_SCHEDULE.every).toBe("off");
    const cadence = (every: BackupSchedule["every"]) => backupCadence({ every, time: "02:30", keep: 7 });
    expect(cadence("off")).toBeNull();
    expect(cadence("day")).toEqual({ every: "day", at: "02:30" });
    expect(cadence("week")).toEqual({ every: "week", weekday: 1, at: "02:30" });
    expect(cadence("month")).toEqual({ every: "month", day: 1, at: "02:30" });
  });

  it("checks how often, a time and a count, and reads the default when none or a bad one is stored", async () => {
    expect(checkBackupSchedule({ every: "week", time: "02:30", keep: 14 })).toEqual({
      ok: true,
      schedule: { every: "week", time: "02:30", keep: 14 },
    });
    expect(checkBackupSchedule({ every: "hour", time: "24:00", keep: 0 })).toEqual({
      ok: false,
      fields: { every: "invalid", time: "invalid", keep: "invalid" },
    });
    // A request names how often: only a stored schedule may leave it out.
    expect(checkBackupSchedule({ time: "02:30", keep: 7 })).toEqual({ ok: false, fields: { every: "invalid" } });
    expect(checkBackupSchedule({ every: "day", time: "2:30", keep: 1.5 })).toMatchObject({ ok: false });
    expect(checkBackupSchedule(null)).toMatchObject({ ok: false });
    expect(checkBackupSchedule({ every: "day", time: "02:30", keep: 366 })).toEqual({
      ok: false,
      fields: { keep: "invalid" },
    });

    const dir = mkdtempSync(join(tmpdir(), "tansu-schedule-"));
    const database = openDatabase(join(dir, "tansu.sqlite"));
    try {
      await runMigrations(
        database,
        [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrationsDir()) }],
        {
          backupDir: join(dir, "backups"),
        },
      );
      expect(await readBackupSchedule(database.db)).toEqual(DEFAULT_BACKUP_SCHEDULE);
      await writeBackupSchedule(database.db, { every: "month", time: "01:15", keep: 3 }, new Date());
      expect(await readBackupSchedule(database.db)).toEqual({ every: "month", time: "01:15", keep: 3 });
      // Saved before there was a choice of how often: it was daily, and an upgrade does not stop it.
      await database.exec(`UPDATE _tansu_settings SET value = '{"time":"01:15","keep":3}' WHERE key = 'backups'`);
      expect(await readBackupSchedule(database.db)).toEqual({ every: "day", time: "01:15", keep: 3 });
      await writeBackupSchedule(database.db, { every: "day", time: "nope", keep: 3 }, new Date());
      expect(await readBackupSchedule(database.db)).toEqual(DEFAULT_BACKUP_SCHEDULE);
      await database.exec(`UPDATE _tansu_settings SET value = '[]' WHERE key = 'backups'`);
      expect(await readBackupSchedule(database.db)).toEqual(DEFAULT_BACKUP_SCHEDULE);
    } finally {
      await database.close();
    }
  });
});

describe("the backup service", () => {
  it("takes a backup, prunes by the stored count, and skips stray files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tansu-service-"));
    const database = openDatabase(join(dir, "tansu.sqlite"));
    try {
      await runMigrations(
        database,
        [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrationsDir()) }],
        {
          backupDir: join(dir, "backups"),
        },
      );
      await writeBackupSchedule(database.db, { every: "off", time: "03:00", keep: 2 }, new Date());
      const backupDir = join(dir, "backups");
      mkdirSync(join(backupDir, "tansu-scheduled-20200101T000000000Z-00000000.sqlite"), { recursive: true });
      writeFileSync(join(backupDir, "notes.txt"), "not a backup");
      const lines: string[] = [];
      const service = createBackupService({
        database,
        dir: backupDir,
        changePending: () => false,
        log: (l) => lines.push(l),
      });
      const taken: string[] = [];
      for (let i = 0; i < 4; i++) {
        const backup = await service.take("scheduled");
        expect(backup.kind).toBe("scheduled");
        expect(backup.bytes).toBeGreaterThan(0);
        taken.push(backup.name);
      }
      const left = listBackups(backupDir).map((b) => b.name);
      expect(left.filter((name) => name.includes("scheduled"))).toEqual([taken[3], taken[2]]);
      // The migration's pre-change backup stays, and so do files that are not backups.
      expect(left.some((name) => name.startsWith("tansu-change-"))).toBe(true);
      expect(readdirSync(backupDir)).toContain("notes.txt");
      expect(lines.some((line) => line.includes("backups pruned"))).toBe(true);
      expect(listBackups(join(dir, "missing"))).toEqual([]);
    } finally {
      await database.close();
    }
  });
});

describe("the backup routes", () => {
  const hasher: PasswordHasher = {
    hash: async (password) => `plain:${password}`,
    verify: async (password, encoded) => encoded === `plain:${password}`,
  };
  let server: Booted | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function start(backupCopyDir: string | null = null) {
    const base = mkdtempSync(join(tmpdir(), "tansu-backup-routes-"));
    const webRoot = join(base, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
    const dataDir = join(base, "data");
    server = await boot({ dataDir, webRoot, hasher, backupCopyDir, log: () => {} });
    const booted = server;
    const headers = async (role: "admin" | "editor") => {
      await createUser(booted.database.db, hasher, { username: role, password: "fifteen characters", role });
      const login = await booted.app.request("/api/_tansu/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: role, password: "fifteen characters" }),
      });
      return { Cookie: login.headers.get("Set-Cookie")?.split(";")[0] ?? "", "Content-Type": "application/json" };
    };
    return { server: booted, dataDir, headers };
  }

  it("list, take, download and reschedule, for the admin only", async () => {
    const { server, dataDir, headers } = await start();
    const admin = await headers("admin");
    const taken = await server.app.request("/api/_tansu/backups", { method: "POST", headers: admin });
    expect(taken.status).toBe(201);
    const { backup } = (await taken.json()) as { backup: BackupFile };
    expect(backup.kind).toBe("manual");

    const list = (await (await server.app.request("/api/_tansu/backups", { headers: admin })).json()) as {
      backups: BackupFile[];
      schedule: unknown;
    };
    expect(list.schedule).toEqual(DEFAULT_BACKUP_SCHEDULE);
    expect(list.backups[0]).toEqual(backup);
    expect(list.backups.map((b) => b.kind)).toContain("change");

    const download = await server.app.request(`/api/_tansu/backups/${backup.name}`, { headers: admin });
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("application/vnd.sqlite3");
    expect(download.headers.get("content-disposition")).toBe(`attachment; filename="${backup.name}"`);
    expect(download.headers.get("cache-control")).toBe("no-store");
    expect(download.headers.get("content-length")).toBe(String(backup.bytes));
    const bytes = new Uint8Array(await download.arrayBuffer());
    expect(Buffer.from(bytes)).toEqual(readFileSync(join(dataDir, "backups", backup.name)));
    expect(new TextDecoder().decode(bytes.slice(0, 15))).toBe("SQLite format 3");

    for (const name of ["tansu.sqlite", "..%2Ftansu.sqlite", "tansu-manual-20200101T000000000Z-00000000.sqlite"])
      expect((await server.app.request(`/api/_tansu/backups/${name}`, { headers: admin })).status).toBe(404);

    const bad = await server.app.request("/api/_tansu/backups/schedule", {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ every: "day", time: "25:00", keep: 3 }),
    });
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { error: { fields: unknown } }).error.fields).toEqual({ time: "invalid" });
    const cadence = async () => {
      const { jobs } = (await (await server.app.request("/api/_tansu/jobs", { headers: admin })).json()) as {
        jobs: { plugin: string; name: string; cadence: unknown }[];
      };
      return jobs.find((job) => job.plugin === "tansu" && job.name === "backup")?.cadence;
    };
    const move = async (schedule: BackupSchedule) => {
      const moved = await server.app.request("/api/_tansu/backups/schedule", {
        method: "PUT",
        headers: admin,
        body: JSON.stringify(schedule),
      });
      expect(await moved.json()).toEqual({ schedule });
    };
    // Off on a new instance: there is no job until the admin asks for one.
    expect(await cadence()).toBeUndefined();
    await move({ every: "week", time: "22:45", keep: 3 });
    expect(await cadence()).toEqual({ every: "week", weekday: 1, at: "22:45" });
    await move({ every: "off", time: "22:45", keep: 3 });
    expect(await cadence()).toBeUndefined();

    const editor = await headers("editor");
    expect((await server.app.request("/api/_tansu/backups", { headers: editor })).status).toBe(403);
    expect((await server.app.request(`/api/_tansu/backups/${backup.name}`, { headers: editor })).status).toBe(403);
  });

  it("copy to the second folder, and tell how it went", async () => {
    const copies = mkdtempSync(join(tmpdir(), "tansu-copies-"));
    const { server, headers } = await start(copies);
    const admin = await headers("admin");
    const read = async () =>
      ((await (await server.app.request("/api/_tansu/backups", { headers: admin })).json()) as { copy: unknown }).copy;
    expect(await read()).toEqual({ copiedAt: null, failed: null, running: false });
    // A change of schedule copies too: it is how an admin frees a full folder.
    await server.app.request("/api/_tansu/backups", { method: "POST", headers: admin });
    await server.app.request("/api/_tansu/backups", { method: "POST", headers: admin });
    expect(readdirSync(copies)).toHaveLength(2);
    expect(await read()).toEqual({ copiedAt: expect.any(String), failed: null, running: false });
    rmSync(join(copies, readdirSync(copies)[0] ?? ""));
    await server.app.request("/api/_tansu/backups/schedule", {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ every: "off", time: "22:45", keep: 3 }),
    });
    expect(readdirSync(copies)).toHaveLength(2);
  });

  it("keeps pre-change backups while a plugin change waits for its restart", async () => {
    const { server, dataDir, headers } = await start();
    const admin = await headers("admin");
    mkdirSync(join(dataDir, "plugins"), { recursive: true });
    writePendingChange(join(dataDir, "plugins"), {
      package: "tansu-plugin-x",
      version: "1.0.0",
      at: new Date().toISOString(),
      rolledBack: false,
    });
    for (let i = 0; i < KEEP_OTHER + 2; i++) await server.database.backup(join(dataDir, "backups"));
    await server.app.request("/api/_tansu/backups", { method: "POST", headers: admin });
    expect(listBackups(join(dataDir, "backups")).filter((b) => b.kind === "change").length).toBeGreaterThan(KEEP_OTHER);
  });
});
