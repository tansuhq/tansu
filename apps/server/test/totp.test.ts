import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  base32Decode,
  confirmTotp,
  createLoginTicket,
  createUser,
  findUser,
  hotp,
  LOGIN_ACCOUNT_LIMIT,
  LOGIN_TICKET_TTL_MS,
  type Role,
  startTotp,
  ticketUser,
  totpStep,
  updateUser,
  verifySecondFactor,
} from "@tansuhq/core";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
});

const PASSWORD = "correct horse battery";
const json = { "Content-Type": "application/json" };

async function start() {
  const base = mkdtempSync(join(tmpdir(), "tansu-totp-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const server = await boot({ dataDir: join(base, "data"), webRoot });
  booted.push(server);
  const { argon2idHasher } = await import("@tansuhq/adapter-node");
  const hasher = argon2idHasher();
  for (const [username, role] of [
    ["ada", "admin"],
    ["eve", "editor"],
  ] as [string, Role][])
    await createUser(server.database.db, hasher, { username, password: PASSWORD, role });
  return server;
}

const call = (server: Booted, method: string, path: string, headers: Record<string, string>, body?: unknown) =>
  server.app.request(`/api/_tansu${path}`, {
    method,
    headers: { ...json, ...headers },
    ...(body === undefined || method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
const codeOf = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;
const cookieOf = (response: Response) => ({ cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" });

const password = (server: Booted, username: string) =>
  call(server, "POST", "/login", {}, { username, password: PASSWORD });

/** The code an authenticator app shows for `secret`, `offset` steps from now. */
const codeFor = async (secret: string, offset = 0, at = new Date()) =>
  hotp(base32Decode(secret) ?? new Uint8Array(), totpStep(at) + offset);

/** Enrols `username` through the API; returns the session, the secret and the recovery codes. */
async function enrol(server: Booted, username: string) {
  const session = cookieOf(await password(server, username));
  const started = (await (await call(server, "POST", "/totp/start", session, {})).json()) as {
    secret: string;
    uri: string;
  };
  // The previous step's code: the login's code step then has a later one to use.
  const confirmed = await call(server, "POST", "/totp/confirm", session, { code: await codeFor(started.secret, -1) });
  expect(confirmed.status).toBe(200);
  const { recoveryCodes } = (await confirmed.json()) as { recoveryCodes: string[] };
  return { session, secret: started.secret, uri: started.uri, recoveryCodes };
}

describe("enrolling in TOTP", () => {
  it("gives a secret and its QR link, turns on after a code, and shows ten recovery codes once", async () => {
    const server = await start();
    const session = cookieOf(await password(server, "ada"));
    expect(await (await call(server, "GET", "/totp", session)).json()).toEqual({
      enabled: false,
      recoveryCodesLeft: 0,
    });
    expect(await codeOf(await call(server, "POST", "/totp/confirm", session, { code: "123456" }))).toBe(
      "totp_not_started",
    );

    const started = (await (await call(server, "POST", "/totp/start", session, {})).json()) as {
      secret: string;
      uri: string;
    };
    expect(started.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(started.uri).toBe(
      `otpauth://totp/Tansu:ada?secret=${started.secret}&issuer=Tansu&algorithm=SHA1&digits=6&period=30`,
    );
    // Not yet in force: the password alone still signs in.
    expect(await (await password(server, "ada")).json()).toMatchObject({ user: { username: "ada" } });

    const wrong = await call(server, "POST", "/totp/confirm", session, { code: "000000" });
    expect(wrong.status).toBe(401);
    expect(await codeOf(wrong)).toBe("invalid_code");
    const right = await call(server, "POST", "/totp/confirm", session, { code: await codeFor(started.secret) });
    const { recoveryCodes } = (await right.json()) as { recoveryCodes: string[] };
    expect(recoveryCodes).toHaveLength(10);
    expect(await (await call(server, "GET", "/totp", session)).json()).toEqual({
      enabled: true,
      recoveryCodesLeft: 10,
    });
    expect(await codeOf(await call(server, "POST", "/totp/start", session, {}))).toBe("totp_enabled");
    expect(await codeOf(await call(server, "POST", "/totp/confirm", session, { code: "123456" }))).toBe("totp_enabled");
    expect((await call(server, "POST", "/totp/confirm", session, {})).status).toBe(400);
  });

  it("stores recovery codes hashed", async () => {
    const server = await start();
    const { recoveryCodes } = await enrol(server, "ada");
    const rows = await server.database.db.all<{ code_hash: string }>(sql`SELECT code_hash FROM _tansu_recovery_codes`);
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/);
      for (const code of recoveryCodes) expect(row.code_hash).not.toContain(code.replace("-", ""));
    }
  });
});

describe("signing in with TOTP on", () => {
  it("makes no session at the password step, and one after the code", async () => {
    const server = await start();
    const { secret } = await enrol(server, "ada");
    const first = await password(server, "ada");
    expect(first.status).toBe(200);
    expect(first.headers.get("Set-Cookie")).toBeNull();
    const { secondFactor, ticket } = (await first.json()) as { secondFactor: string; ticket: string };
    expect(secondFactor).toBe("totp");

    const wrong = await call(server, "POST", "/login/totp", {}, { ticket, code: "000000" });
    expect(await codeOf(wrong)).toBe("invalid_code");
    // The ticket survives a mistyped code.
    const right = await call(server, "POST", "/login/totp", {}, { ticket, code: await codeFor(secret) });
    expect(right.status).toBe(200);
    expect(await right.json()).toEqual({ user: { id: expect.any(Number), username: "ada", role: "admin" } });
    const me = await call(server, "GET", "/me", cookieOf(right));
    expect(me.status).toBe(200);
    // Spent: the ticket does not sign in twice.
    const again = await call(server, "POST", "/login/totp", {}, { ticket, code: await codeFor(secret, 1) });
    expect(await codeOf(again)).toBe("invalid_ticket");
  });

  it("refuses a replayed code, and takes a recovery code once", async () => {
    const server = await start();
    const { secret, recoveryCodes } = await enrol(server, "ada");
    const ticket = async () => ((await (await password(server, "ada")).json()) as { ticket: string }).ticket;
    const code = await codeFor(secret);
    expect((await call(server, "POST", "/login/totp", {}, { ticket: await ticket(), code })).status).toBe(200);
    const replay = await call(server, "POST", "/login/totp", {}, { ticket: await ticket(), code });
    expect(await codeOf(replay)).toBe("invalid_code");

    const recovery = recoveryCodes[0] ?? "";
    const lower = ` ${recovery.toLowerCase()} `;
    expect((await call(server, "POST", "/login/totp", {}, { ticket: await ticket(), code: lower })).status).toBe(200);
    const spent = await call(server, "POST", "/login/totp", {}, { ticket: await ticket(), code: recovery });
    expect(await codeOf(spent)).toBe("invalid_code");
    const session = cookieOf(
      await call(server, "POST", "/login/totp", {}, { ticket: await ticket(), code: recoveryCodes[1] }),
    );
    expect(await (await call(server, "GET", "/totp", session)).json()).toEqual({ enabled: true, recoveryCodesLeft: 8 });
  });

  it("refuses unknown, malformed and expired tickets, and a bad body", async () => {
    const server = await start();
    const db = server.database.db;
    await enrol(server, "ada");
    for (const ticket of ["nope", "A".repeat(43)])
      expect(await codeOf(await call(server, "POST", "/login/totp", {}, { ticket, code: "123456" }))).toBe(
        "invalid_ticket",
      );
    expect((await call(server, "POST", "/login/totp", {}, { ticket: "x" })).status).toBe(400);
    const ada = await findUser(db, "ada");
    const t0 = new Date("2030-01-01T00:00:00Z");
    const ticket = await createLoginTicket(db, ada?.id ?? 0, t0);
    expect(await ticketUser(db, ticket, new Date(t0.getTime() + LOGIN_TICKET_TTL_MS - 1))).toBe(ada?.id);
    expect(await ticketUser(db, ticket, new Date(t0.getTime() + LOGIN_TICKET_TTL_MS))).toBeNull();
  });

  it("counts wrong codes against the login limit, and locks the password step too", async () => {
    const server = await start();
    await enrol(server, "ada");
    const { ticket } = (await (await password(server, "ada")).json()) as { ticket: string };
    // The password step above counted once; it is not taken back until a code succeeds.
    for (let i = 1; i < LOGIN_ACCOUNT_LIMIT.limit; i++)
      expect((await call(server, "POST", "/login/totp", {}, { ticket, code: "000000" })).status).toBe(401);
    const locked = await call(server, "POST", "/login/totp", {}, { ticket, code: "000000" });
    expect(locked.status).toBe(429);
    expect(locked.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect((await password(server, "ada")).status).toBe(429);
  });

  it("tells a disabled account so only after a valid code", async () => {
    const server = await start();
    const { secret } = await enrol(server, "eve");
    const { ticket } = (await (await password(server, "eve")).json()) as { ticket: string };
    await updateUser(server.database.db, (await findUser(server.database.db, "eve"))?.id ?? 0, { disabled: true });
    const response = await call(server, "POST", "/login/totp", {}, { ticket, code: await codeFor(secret) });
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("account_disabled");
  });

  it("accepts one step of drift and no code from a step already used", async () => {
    const server = await start();
    const db = server.database.db;
    const ada = await findUser(db, "ada");
    if (!ada) throw new Error("no ada");
    const t0 = new Date("2030-01-01T00:00:15Z");
    const { secret } = await startTotp(db, ada);
    await confirmTotp(db, ada.id, await codeFor(secret, -1, t0), t0);
    expect(await verifySecondFactor(db, ada.id, await codeFor(secret, 2, t0), t0)).toBe(false);
    expect(await verifySecondFactor(db, ada.id, await codeFor(secret, 0, t0), t0)).toBe(true);
    // An earlier step than the last one used is a replay, even inside the drift window.
    expect(await verifySecondFactor(db, ada.id, await codeFor(secret, -1, t0), t0)).toBe(false);
    expect(await verifySecondFactor(db, ada.id, await codeFor(secret, 1, t0), t0)).toBe(true);
    expect(await verifySecondFactor(db, ada.id, "not a code", t0)).toBe(false);
  });
});

describe("turning TOTP off", () => {
  it("needs a valid code or recovery code, then the password alone signs in", async () => {
    const server = await start();
    const { session, recoveryCodes } = await enrol(server, "ada");
    const wrong = await call(server, "POST", "/totp/disable", session, { code: "000000" });
    expect(await codeOf(wrong)).toBe("invalid_code");
    expect((await call(server, "POST", "/totp/disable", session, { code: recoveryCodes[0] })).status).toBe(204);
    expect(await (await call(server, "GET", "/totp", session)).json()).toEqual({
      enabled: false,
      recoveryCodesLeft: 0,
    });
    expect(await codeOf(await call(server, "POST", "/totp/disable", session, { code: "123456" }))).toBe(
      "totp_not_enabled",
    );
    expect(await (await password(server, "ada")).json()).toMatchObject({ user: { username: "ada" } });
  });

  it("is rate limited like a login", async () => {
    const server = await start();
    const { session } = await enrol(server, "eve");
    for (let i = 0; i < LOGIN_ACCOUNT_LIMIT.limit; i++)
      expect((await call(server, "POST", "/totp/disable", session, { code: "000000" })).status).toBe(401);
    expect((await call(server, "POST", "/totp/disable", session, { code: "000000" })).status).toBe(429);
  });
});
