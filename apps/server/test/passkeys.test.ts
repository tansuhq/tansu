import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createUser,
  findUser,
  LOGIN_ACCOUNT_LIMIT,
  PASSKEY_CHALLENGE_TTL_MS,
  PASSKEY_MAX_CHALLENGES,
  PASSKEY_OPTIONS_LIMIT,
  PASSKEYS_PER_USER,
  PasskeyError,
  passkeyAvailability,
  passkeyName,
  type RelyingParty,
  type Role,
  registerPasskey,
  registrationOptions,
  updateUser,
  verifyPasskeyLogin,
} from "@tansuhq/core";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";
import { SoftAuthenticator } from "./soft-authenticator.ts";

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
});

const PUBLIC_URL = "https://tansu.example.org/finance";
const SITE = { origin: "https://tansu.example.org", rpId: "tansu.example.org" };
const RP: RelyingParty = { id: SITE.rpId, origin: SITE.origin, name: "Tansu" };
const PASSWORD = "correct horse battery";
const json = { "Content-Type": "application/json" };

async function start(publicUrl: string | null = PUBLIC_URL) {
  const base = mkdtempSync(join(tmpdir(), "tansu-passkeys-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const server = await boot({ dataDir: join(base, "data"), webRoot, publicUrl });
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

const call = async (server: Booted, method: string, path: string, headers: Record<string, string>, body?: unknown) =>
  server.app.request(`/api/_tansu${path}`, {
    method,
    headers: { ...json, ...headers },
    ...(body === undefined || method === "GET" ? {} : { body: JSON.stringify(body) }),
  });

const codeOf = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;

async function signIn(server: Booted, username: string): Promise<Record<string, string>> {
  const response = await call(server, "POST", "/login", {}, { username, password: PASSWORD });
  expect(response.status, username).toBe(200);
  return { cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
}

type CreateOptions = { challenge: string; user: { id: string }; excludeCredentials?: { id: string }[] };

async function register(
  server: Booted,
  session: Record<string, string>,
  key = new SoftAuthenticator(),
  name = "Laptop",
) {
  const options = (await (
    await call(server, "POST", "/passkeys/register/options", session, {})
  ).json()) as CreateOptions;
  const response = await call(server, "POST", "/passkeys/register", session, {
    name,
    response: await key.create(options, SITE),
  });
  expect(response.status, await response.clone().text()).toBe(201);
  return key;
}

const loginOptions = async (server: Booted) =>
  (await (await call(server, "POST", "/passkeys/login/options", {}, {})).json()) as { challenge: string };

describe("passkeyAvailability", () => {
  it("needs TANSU_PUBLIC_URL with https and a domain, or http on localhost", () => {
    expect(passkeyAvailability(null)).toEqual({ enabled: false, reason: "no_public_url" });
    expect(passkeyAvailability(PUBLIC_URL)).toEqual({ enabled: true, rp: RP });
    expect(passkeyAvailability("http://localhost:7070")).toEqual({
      enabled: true,
      rp: { id: "localhost", origin: "http://localhost:7070", name: "Tansu" },
    });
    expect(passkeyAvailability("http://tansu.localhost").enabled).toBe(true);
    for (const url of ["http://nas.lan", "https://192.168.1.4", "http://127.0.0.1:7070", "https://[::1]"])
      expect(passkeyAvailability(url), url).toEqual({ enabled: false, reason: "insecure_origin" });
  });

  it("trims names and keeps them 1 to 64 characters", () => {
    expect(passkeyName("  Phone ")).toBe("Phone");
    for (const bad of ["", "   ", "x".repeat(65), 7, undefined])
      expect(() => passkeyName(bad), String(bad)).toThrow(PasskeyError);
  });
});

describe("passkeys without a public URL", () => {
  it("say why they are off and refuse the ceremonies", async () => {
    const server = await start(null);
    expect(await (await call(server, "GET", "/passkeys/availability", {})).json()).toEqual({
      enabled: false,
      reason: "no_public_url",
    });
    const ada = await signIn(server, "ada");
    for (const path of [
      "/passkeys/register/options",
      "/passkeys/register",
      "/passkeys/login/options",
      "/passkeys/login",
    ]) {
      const response = await call(server, "POST", path, ada, {});
      expect(response.status, path).toBe(404);
      expect(await codeOf(response)).toBe("passkeys_disabled");
    }
  });
});

describe("registering a passkey", () => {
  it("stores it under the signed-in user and lists it", async () => {
    const server = await start();
    expect(await (await call(server, "GET", "/passkeys/availability", {})).json()).toEqual({ enabled: true });
    const ada = await signIn(server, "ada");
    const options = (await (await call(server, "POST", "/passkeys/register/options", ada, {})).json()) as {
      rp: { id: string };
      user: { name: string };
      authenticatorSelection: { residentKey: string; userVerification: string };
      attestation: string;
    };
    expect(options.rp.id).toBe("tansu.example.org");
    expect(options.user.name).toBe("ada");
    expect(options.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
    expect(options.attestation).toBe("none");

    const key = await register(server, ada);
    const listed = (await (await call(server, "GET", "/passkeys", ada)).json()) as {
      passkeys: { id: string; name: string; lastUsedAt: string | null }[];
    };
    expect(listed.passkeys).toEqual([
      { id: key.credentialId, name: "Laptop", createdAt: expect.any(String), lastUsedAt: null },
    ]);
    // eve sees none of ada's.
    expect(await (await call(server, "GET", "/passkeys", await signIn(server, "eve"))).json()).toEqual({
      passkeys: [],
    });
    // The next registration tells the browser to skip the one it has.
    const next = (await (await call(server, "POST", "/passkeys/register/options", ada, {})).json()) as CreateOptions;
    expect(next.excludeCredentials?.map((c) => c.id)).toEqual([key.credentialId]);
  });

  it("refuses a reused challenge, another site's origin or rp id, and no user verification", async () => {
    const server = await start();
    const ada = await signIn(server, "ada");
    const fresh = async () =>
      (await (await call(server, "POST", "/passkeys/register/options", ada, {})).json()) as CreateOptions;
    const attempt = async (response: unknown) =>
      call(server, "POST", "/passkeys/register", ada, { name: "x", response });

    const used = await fresh();
    expect((await attempt(await new SoftAuthenticator().create(used, SITE))).status).toBe(201);
    const again = await attempt(await new SoftAuthenticator().create(used, SITE));
    expect(again.status).toBe(422);
    expect(await codeOf(again)).toBe("invalid_passkey");

    for (const ceremony of [
      { ...SITE, origin: "https://evil.example" },
      { ...SITE, rpId: "evil.example" },
      { ...SITE, userVerified: false },
      { ...SITE, challenge: "bm90LWEtY2hhbGxlbmdl" },
    ]) {
      const response = await attempt(await new SoftAuthenticator().create(await fresh(), ceremony));
      expect(response.status, JSON.stringify(ceremony)).toBe(422);
    }
    expect(
      ((await (await call(server, "GET", "/passkeys", ada)).json()) as { passkeys: unknown[] }).passkeys,
    ).toHaveLength(1);
  });

  it("binds the challenge to the user who asked for it", async () => {
    const server = await start();
    const ada = await signIn(server, "ada");
    const eve = await signIn(server, "eve");
    const adas = (await (await call(server, "POST", "/passkeys/register/options", ada, {})).json()) as CreateOptions;
    const response = await call(server, "POST", "/passkeys/register", eve, {
      name: "stolen",
      response: await new SoftAuthenticator().create(adas, SITE),
    });
    expect(response.status).toBe(422);
  });

  it("refuses the same credential twice, a bad name or body, and more than the cap", async () => {
    const server = await start();
    const ada = await signIn(server, "ada");
    const key = await register(server, ada);
    const options = (await (await call(server, "POST", "/passkeys/register/options", ada, {})).json()) as CreateOptions;
    const twice = await call(server, "POST", "/passkeys/register", ada, {
      name: "again",
      response: await key.create(options, SITE),
    });
    expect(twice.status).toBe(409);
    expect(await codeOf(twice)).toBe("passkey_exists");

    const unnamed = await call(server, "POST", "/passkeys/register", ada, {
      name: " ",
      response: await new SoftAuthenticator().create(options, SITE),
    });
    expect(await codeOf(unnamed)).toBe("invalid_name");
    expect((await call(server, "POST", "/passkeys/register", ada, { name: "x" })).status).toBe(400);

    for (let i = 1; i < PASSKEYS_PER_USER; i++) await register(server, ada);
    const full = await call(server, "POST", "/passkeys/register/options", ada, {});
    expect(full.status).toBe(409);
    expect(await codeOf(full)).toBe("too_many_passkeys");
  });

  it("expires a challenge after five minutes", async () => {
    const server = await start();
    const db = server.database.db;
    const user = await findUser(db, "ada");
    if (!user) throw new Error("no ada");
    const t0 = new Date("2030-01-01T00:00:00Z");
    const options = await registrationOptions(db, RP, user, t0);
    const late = new Date(t0.getTime() + PASSKEY_CHALLENGE_TTL_MS);
    const response = await new SoftAuthenticator().create(options, SITE);
    await expect(registerPasskey(db, RP, user, { name: "late", response }, late)).rejects.toMatchObject({
      code: "invalid_passkey",
    });
    // A full cap of the last registration is checked again after verifying.
    const fresh = await registrationOptions(db, RP, user, t0);
    await expect(
      registerPasskey(db, RP, user, { name: "ok", response: await new SoftAuthenticator().create(fresh, SITE) }, t0),
    ).resolves.toMatchObject({ name: "ok" });
  });

  it("keeps at most so many challenges waiting", async () => {
    const server = await start();
    const db = server.database.db;
    const later = new Date(Date.now() + 60_000).toISOString();
    await db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${PASSKEY_MAX_CHALLENGES})
      INSERT INTO _tansu_passkey_challenges (challenge_hash, purpose, expires_at) SELECT 'h' || i, 'login', ${later} FROM n`);
    const response = await call(server, "POST", "/passkeys/login/options", {}, {});
    expect(response.status).toBe(429);
    expect(await codeOf(response)).toBe("too_many_challenges");
    // Expired ones are dropped first.
    await db.run(sql`UPDATE _tansu_passkey_challenges SET expires_at = '2000-01-01T00:00:00.000Z'`);
    expect((await call(server, "POST", "/passkeys/login/options", {}, {})).status).toBe(200);
  });
});

describe("signing in with a passkey", () => {
  it("creates the same session a password does, and records the use", async () => {
    const server = await start();
    const key = await register(server, await signIn(server, "ada"));
    const options = await loginOptions(server);
    expect(options).toMatchObject({ rpId: "tansu.example.org", userVerification: "required" });
    const login = await call(server, "POST", "/passkeys/login", {}, { response: await key.get(options, SITE) });
    expect(login.status).toBe(200);
    expect(await login.json()).toEqual({ user: { id: expect.any(Number), username: "ada", role: "admin" } });
    const cookie = login.headers.get("Set-Cookie") ?? "";
    expect(cookie).toContain("__Host-tansu_session=");
    expect(cookie).toContain("HttpOnly");
    const me = await call(server, "GET", "/me", { cookie: cookie.split(";")[0] ?? "" });
    expect(((await me.json()) as { user: { username: string } }).user.username).toBe("ada");
    const listed = (await (await call(server, "GET", "/passkeys", { cookie: cookie.split(";")[0] ?? "" })).json()) as {
      passkeys: { lastUsedAt: string | null }[];
    };
    expect(listed.passkeys[0]?.lastUsedAt).toEqual(expect.any(String));
  });

  it("uses a challenge once, and only one meant for signing in", async () => {
    const server = await start();
    const key = await register(server, await signIn(server, "ada"));
    const login = async (response: unknown) => call(server, "POST", "/passkeys/login", {}, { response });

    const options = await loginOptions(server);
    expect((await login(await key.get(options, SITE))).status).toBe(200);
    const reused = await login(await key.get(options, SITE));
    expect(reused.status).toBe(401);
    expect(await codeOf(reused)).toBe("invalid_credentials");

    // A registration challenge does not sign in.
    const ada = await signIn(server, "ada");
    const reg = (await (await call(server, "POST", "/passkeys/register/options", ada, {})).json()) as CreateOptions;
    expect((await login(await key.get(reg, SITE))).status).toBe(401);
    // Nor does a body that is no credential.
    expect((await call(server, "POST", "/passkeys/login", {}, { response: { id: "x" } })).status).toBe(400);
    // The key still works after all that.
    expect((await login(await key.get(await loginOptions(server), SITE))).status).toBe(200);
  });

  it("refuses a forged or stale assertion", async () => {
    type Answer = (key: SoftAuthenticator, o: { challenge: string }) => Promise<unknown>;
    const cases: [string, Answer][] = [
      ["wrong origin", (key, o) => key.get(o, { ...SITE, origin: "https://evil.example" })],
      ["wrong rp id", (key, o) => key.get(o, { ...SITE, rpId: "evil.example" })],
      ["no user verification", (key, o) => key.get(o, { ...SITE, userVerified: false })],
      ["unknown key", (_key, o) => new SoftAuthenticator().get(o, SITE)],
      ["counter regression", (key, o) => key.get(o, { ...SITE, counter: 1 })],
      ["foreign user handle", (key, o) => key.get(o, { ...SITE, userHandle: "OTk5" })],
      ["unknown challenge", (key, o) => key.get(o, { ...SITE, challenge: "bm90LWEtY2hhbGxlbmdl" })],
    ];
    for (const [label, answer] of cases) {
      const server = await start();
      const key = await register(server, await signIn(server, "ada"));
      // One good sign-in first, so the stored counter is 1.
      await call(server, "POST", "/passkeys/login", {}, { response: await key.get(await loginOptions(server), SITE) });
      const response = await call(
        server,
        "POST",
        "/passkeys/login",
        {},
        {
          response: await answer(key, await loginOptions(server)),
        },
      );
      expect(response.status, label).toBe(401);
    }
  });

  it("works for authenticators that keep no counter", async () => {
    const server = await start();
    const db = server.database.db;
    const user = await findUser(db, "ada");
    if (!user) throw new Error("no ada");
    const key = await register(server, await signIn(server, "ada"));
    for (let i = 0; i < 2; i++) {
      const response = await call(
        server,
        "POST",
        "/passkeys/login",
        {},
        {
          response: await key.get(await loginOptions(server), { ...SITE, counter: 0 }),
        },
      );
      expect(response.status).toBe(200);
    }
    // And verifyPasskeyLogin refuses a key that belongs to someone else.
    const eve = await findUser(db, "eve");
    if (!eve) throw new Error("no eve");
    const options = await loginOptions(server);
    expect(await verifyPasskeyLogin(db, RP, eve, (await key.get(options, SITE)) as never)).toBe(false);
  });

  it("tells a disabled account so only after a valid assertion", async () => {
    const server = await start();
    const db = server.database.db;
    const eve = await signIn(server, "eve");
    const key = await register(server, eve);
    const eveId = (await findUser(db, "eve"))?.id ?? 0;
    await updateUser(db, eveId, { disabled: true });
    const forged = await call(
      server,
      "POST",
      "/passkeys/login",
      {},
      {
        response: await key.get(await loginOptions(server), { ...SITE, origin: "https://evil.example" }),
      },
    );
    expect(forged.status).toBe(401);
    const real = await call(
      server,
      "POST",
      "/passkeys/login",
      {},
      { response: await key.get(await loginOptions(server), SITE) },
    );
    expect(real.status).toBe(403);
    expect(await codeOf(real)).toBe("account_disabled");
  });

  it("counts failures against the same limit as passwords", async () => {
    const server = await start();
    const key = await register(server, await signIn(server, "ada"));
    for (let i = 0; i < LOGIN_ACCOUNT_LIMIT.limit; i++) {
      const response = await call(
        server,
        "POST",
        "/passkeys/login",
        {},
        {
          response: await key.get(await loginOptions(server), { ...SITE, rpId: "evil.example" }),
        },
      );
      expect(response.status).toBe(401);
    }
    const locked = await call(
      server,
      "POST",
      "/passkeys/login",
      {},
      {
        response: await key.get(await loginOptions(server), SITE),
      },
    );
    expect(locked.status).toBe(429);
    expect(locked.headers.get("Retry-After")).toMatch(/^\d+$/);
    // The password login is locked for this account too.
    const password = await call(server, "POST", "/login", {}, { username: "ada", password: PASSWORD });
    expect(password.status).toBe(429);
  });

  it("locks a client out of new challenges after too many failures from its address", async () => {
    const server = await start();
    for (let i = 0; i < 20; i++) {
      const response = await call(
        server,
        "POST",
        "/passkeys/login",
        {},
        {
          response: await new SoftAuthenticator().get(await loginOptions(server), SITE),
        },
      );
      expect(response.status).toBe(401);
    }
    expect((await call(server, "POST", "/passkeys/login/options", {}, {})).status).toBe(429);
    expect((await call(server, "POST", "/passkeys/login", {}, {})).status).toBe(429);
  });
});

describe("sign-in challenges", () => {
  it("are limited per address, and a sign-in clears the count", async () => {
    const server = await start();
    const key = await register(server, await signIn(server, "ada"));
    for (let i = 1; i < PASSKEY_OPTIONS_LIMIT.limit; i++) await loginOptions(server);
    const last = await loginOptions(server);
    expect((await call(server, "POST", "/passkeys/login", {}, { response: await key.get(last, SITE) })).status).toBe(
      200,
    );
    for (let i = 0; i < PASSKEY_OPTIONS_LIMIT.limit; i++)
      expect((await call(server, "POST", "/passkeys/login/options", {}, {})).status).toBe(200);
    const refused = await call(server, "POST", "/passkeys/login/options", {}, {});
    expect(refused.status).toBe(429);
    expect(await codeOf(refused)).toBe("too_many_attempts");
  });
});

describe("managing passkeys", () => {
  it("renames and removes one's own, and nobody else's", async () => {
    const server = await start();
    const ada = await signIn(server, "ada");
    const eve = await signIn(server, "eve");
    const key = await register(server, ada);
    const path = `/passkeys/${key.credentialId}`;

    expect(await codeOf(await call(server, "PATCH", path, eve, { name: "mine" }))).toBe("no_such_passkey");
    expect((await call(server, "DELETE", path, eve, {})).status).toBe(404);
    expect(await codeOf(await call(server, "PATCH", path, ada, { name: "" }))).toBe("invalid_name");
    expect((await call(server, "PATCH", path, ada, [])).status).toBe(400);

    expect((await call(server, "PATCH", path, ada, { name: " Phone " })).status).toBe(204);
    const listed = (await (await call(server, "GET", "/passkeys", ada)).json()) as { passkeys: { name: string }[] };
    expect(listed.passkeys.map((p) => p.name)).toEqual(["Phone"]);

    expect((await call(server, "DELETE", path, ada, {})).status).toBe(204);
    expect(await (await call(server, "GET", "/passkeys", ada)).json()).toEqual({ passkeys: [] });
    const gone = await call(
      server,
      "POST",
      "/passkeys/login",
      {},
      { response: await key.get(await loginOptions(server), SITE) },
    );
    expect(gone.status).toBe(401);
  });
});
