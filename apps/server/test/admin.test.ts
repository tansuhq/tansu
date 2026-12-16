import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { base32Decode, confirmTotp, createUser, hotp, startTotp, totpEnabled, totpStep } from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { ADMIN_USAGE, runAdmin } from "../src/admin.ts";
import { type Booted, boot } from "../src/boot.ts";

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
});

const hasher = {
  hash: async (password: string) => `plain:${password}`,
  verify: async (password: string, hash: string) => hash === `plain:${password}`,
};

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line: string) => out.push(line), err: (line: string) => err.push(line) } };
}

describe("reset-password", () => {
  it("sets a random password, signs the user out and turns their second factor off", async () => {
    const base = mkdtempSync(join(tmpdir(), "tansu-admin-"));
    const dataDir = join(base, "data");
    const webRoot = join(base, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
    const server = await boot({ dataDir, webRoot, hasher });
    booted.push(server);
    const db = server.database.db;
    const ada = await createUser(db, hasher, { username: "ada", password: "an old long password", role: "admin" });
    const { secret } = await startTotp(db, ada);
    await confirmTotp(db, ada.id, await hotp(base32Decode(secret) ?? new Uint8Array(), totpStep(new Date())));
    const login = await server.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "ada", password: "an old long password" }),
    });
    expect(await login.json()).toMatchObject({ secondFactor: "totp" });

    const run = io();
    expect(await runAdmin(["reset-password", "ADA"], { dataDir, io: run.io, hasher })).toBe(0);
    const password = /New password for ADA: ([a-z2-7]{24})$/.exec(run.out[0] ?? "")?.[1];
    expect(password).toBeDefined();
    expect(run.out[1]).toContain("second factor is off");
    expect(await totpEnabled(db, ada.id)).toBe(false);

    const after = await server.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "ada", password }),
    });
    expect(await after.json()).toMatchObject({ user: { username: "ada" } });
  });

  it("says what is wrong: usage, no instance, no such user", async () => {
    const empty = mkdtempSync(join(tmpdir(), "tansu-admin-empty-"));
    for (const args of [[], ["reset-password"], ["reset-password", "a", "b"], ["drop-everything", "a"]]) {
      const run = io();
      expect(await runAdmin(args, { dataDir: empty, io: run.io, hasher }), args.join(" ")).toBe(2);
      expect(run.err).toEqual([ADMIN_USAGE]);
    }
    const missing = io();
    expect(await runAdmin(["reset-password", "ada"], { dataDir: empty, io: missing.io, hasher })).toBe(1);
    expect(missing.err[0]).toContain("no instance in");

    const base = mkdtempSync(join(tmpdir(), "tansu-admin-nouser-"));
    const webRoot = join(base, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "x");
    const server = await boot({ dataDir: join(base, "data"), webRoot, hasher });
    booted.push(server);
    const nobody = io();
    expect(await runAdmin(["reset-password", "zed"], { dataDir: join(base, "data"), io: nobody.io, hasher })).toBe(1);
    expect(nobody.err).toEqual(["admin: no such user"]);
  });
});
