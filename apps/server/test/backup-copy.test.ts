import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase, readMigrations } from "@tansuhq/adapter-node";
import {
  type BackupFile,
  type BackupKind,
  backupFileName,
  backupsToCopy,
  CORE_MIGRATIONS_OWNER,
  runMigrations,
  writeBackupSchedule,
} from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { copyFailure, createBackupCopier } from "../src/backup-copy.ts";
import { createBackupService } from "../src/backups.ts";
import { coreMigrationsDir } from "../src/boot.ts";
import { serverPermissions } from "../src/sandbox.ts";

// The second folder for backups (M9-07, ADR 0032).

const at = (day: number) => new Date(Date.UTC(2026, 0, 1 + day, 3));
const nameOf = (kind: BackupKind, day: number) => backupFileName(kind, at(day), "0a1b2c3d");
const file = (kind: BackupKind, day: number): BackupFile => ({
  name: nameOf(kind, day),
  kind,
  at: at(day).toISOString(),
  bytes: 1,
});

describe("which backups are copied", () => {
  it("are the scheduled and manual ones that are missing and that retention keeps, oldest first", () => {
    const here = [
      file("scheduled", 4),
      file("change", 3),
      file("manual", 2),
      file("scheduled", 1),
      file("scheduled", 0),
    ];
    const names = (there: BackupFile[], keep: number) => backupsToCopy(here, there, keep).map((f) => f.name);
    expect(names([], 7)).toEqual([0, 1, 2, 4].map((day) => nameOf(day === 2 ? "manual" : "scheduled", day)));
    expect(names([file("scheduled", 4), file("manual", 2)], 7)).toEqual([
      nameOf("scheduled", 0),
      nameOf("scheduled", 1),
    ]);
    // Two newer ones are there already: an old one would be deleted as soon as it arrived.
    expect(names([file("scheduled", 9), file("scheduled", 8)], 2)).toEqual([nameOf("manual", 2)]);
  });
});

describe("the reason a copy failed", () => {
  it("comes from the error's code", () => {
    const of = (code: string) => copyFailure(Object.assign(new Error("x"), { code }));
    expect(["ENOENT", "ENOTDIR", "EACCES", "EROFS", "ERR_ACCESS_DENIED", "ENOSPC", "EDQUOT", "EIO"].map(of)).toEqual([
      "missing",
      "missing",
      "denied",
      "denied",
      "denied",
      "full",
      "full",
      "failed",
    ]);
    expect(copyFailure(null)).toBe("failed");
  });
});

describe("the copier", () => {
  const closing: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closing.splice(0)) await close();
  });

  async function start(options: { waitMs?: number } = {}) {
    const base = mkdtempSync(join(tmpdir(), "tansu-copy-"));
    const dir = join(base, "data", "backups");
    const copyDir = join(base, "copies");
    mkdirSync(dir, { recursive: true });
    mkdirSync(copyDir);
    const database = openDatabase(join(base, "data", "tansu.sqlite"));
    closing.push(() => database.close());
    await runMigrations(database, [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrationsDir()) }], {
      backupDir: dir,
    });
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    const copier = createBackupCopier({ db: database.db, dir, copyDir, log, ...options });
    const service = createBackupService({ database, dir, changePending: () => false, log, copier });
    return { dir, copyDir, database, copier, service, lines };
  }

  it("copies a backup whole, readable by its owner only, and says when", async () => {
    const { dir, copyDir, copier, service } = await start();
    expect(await copier.status()).toEqual({ copiedAt: null, failed: null, running: false });
    // Larger than one read, and what a copy cut short left behind.
    const big = nameOf("scheduled", 0);
    writeFileSync(join(dir, big), Buffer.alloc(2_500_000, 7));
    writeFileSync(join(copyDir, `${nameOf("scheduled", 1)}.part`), "half");
    const { name } = await service.take("manual");
    expect(readdirSync(copyDir).sort()).toEqual([name, big].sort());
    for (const copy of [name, big]) expect(readFileSync(join(copyDir, copy))).toEqual(readFileSync(join(dir, copy)));
    expect(statSync(join(copyDir, name)).mode & 0o777).toBe(0o600);
    expect(await copier.status()).toEqual({ copiedAt: expect.any(String), failed: null, running: false });
  });

  it("prunes by the same retention, and touches only what it copies", async () => {
    const { copyDir, database, service } = await start();
    await writeBackupSchedule(database.db, { every: "day", time: "03:00", keep: 2 }, new Date());
    const others = [
      "notes.txt",
      "tansu.sqlite",
      "holiday.part",
      ...Array.from({ length: 12 }, (_, i) => nameOf("change", i)),
    ];
    for (const other of others) writeFileSync(join(copyDir, other), "someone else's");
    const taken: string[] = [];
    for (let i = 0; i < 4; i++) taken.push((await service.take("scheduled")).name);
    expect(readdirSync(copyDir).sort()).toEqual([...others, ...taken.slice(2)].sort());
  });

  it("never fails the backup: a missing folder is told, then caught up with", async () => {
    const { dir, copyDir, copier, service, lines } = await start();
    rmSync(copyDir, { recursive: true });
    const first = await service.take("manual");
    expect(existsSync(join(dir, first.name))).toBe(true);
    // The folder is not made up: an absent mount must not fill the server's own disk.
    expect(existsSync(copyDir)).toBe(false);
    expect(await copier.status()).toEqual({
      copiedAt: null,
      failed: { at: expect.any(String), reason: "missing" },
      running: false,
    });
    expect(lines.filter((line) => line.includes("backup copy failed"))).toHaveLength(1);
    expect(lines.join()).not.toContain(copyDir);

    mkdirSync(copyDir);
    const second = await service.take("manual");
    expect(readdirSync(copyDir).sort()).toEqual([first.name, second.name].sort());
    expect(await copier.status()).toMatchObject({ copiedAt: expect.any(String), failed: null });
  });

  it("leaves nothing under a backup's name when a copy breaks off, and keeps the last good time", async () => {
    const { dir, copyDir, copier, service } = await start();
    const good = await service.take("manual");
    const { copiedAt } = await copier.status();
    // A folder where the partial file goes makes the write fail on every system, root included.
    const next = nameOf("scheduled", 400);
    writeFileSync(join(dir, next), "a backup");
    mkdirSync(join(copyDir, `${next}.part`, "x"), { recursive: true });
    await copier.sync();
    expect(readdirSync(copyDir).sort()).toEqual([good.name, `${next}.part`].sort());
    expect(await copier.status()).toEqual({
      copiedAt,
      failed: { at: expect.any(String), reason: "failed" },
      running: false,
    });
  });

  it.skipIf(process.getuid?.() === 0)("tells a folder it may not write in", async () => {
    const { copyDir, copier, service } = await start();
    chmodSync(copyDir, 0o500);
    await service.take("manual");
    expect((await copier.status()).failed?.reason).toBe("denied");
  });

  it("does not hold a backup up longer than its wait", async () => {
    const { copier, service, copyDir } = await start({ waitMs: 0 });
    const { name } = await service.take("manual");
    await copier.idle();
    expect(readdirSync(copyDir)).toEqual([name]);
    expect((await copier.status()).running).toBe(false);
  });

  it("survives a database that closes under it", async () => {
    const { copier, database } = await start({ waitMs: 0 });
    closing.length = 0;
    const going = copier.sync();
    await database.close();
    await going;
    await copier.idle();
  });
});

describe("under the server's permission profile", () => {
  // Node turns whole calls off there (fsync, for one), whatever folder they are for.
  it("a copy works in the second folder, and nowhere else", async () => {
    const base = mkdtempSync(join(tmpdir(), "tansu-copy-profile-"));
    const folder = (name: string) => {
      mkdirSync(join(base, name));
      return join(base, name);
    };
    const [data, copies, other] = [folder("data"), folder("copies"), folder("other")];
    writeFileSync(join(data, "b.sqlite"), "a backup");
    const app = fileURLToPath(new URL("../../..", import.meta.url));
    const script = `
      const { copyWhole } = await import(${JSON.stringify(new URL("../src/backup-copy.ts", import.meta.url).href)});
      const [from, ...to] = process.argv.slice(1);
      for (const path of to) await copyWhole(from, path).then(() => console.log("copied"), (e) => console.log(e.code));`;
    const child = spawn(
      process.execPath,
      [
        ...serverPermissions(app, data, copies),
        "--input-type=module",
        "-e",
        script,
        join(data, "b.sqlite"),
        join(copies, "b.sqlite"),
        join(other, "b.sqlite"),
      ],
      { env: { ...process.env, NODE_OPTIONS: "" }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    expect(await new Promise((done) => child.on("close", done)), err).toBe(0);
    expect(out.trim().split("\n")).toEqual(["copied", "ERR_ACCESS_DENIED"]);
    expect(readFileSync(join(copies, "b.sqlite"), "utf8")).toBe("a backup");
  }, 20_000);
});
