import { describe, expect, it, vi } from "vitest";
import {
  addPasskey,
  ceremonyCode,
  loadPasskeys,
  type Passkey,
  type PasskeyLogin,
  type PasskeysAction,
  type PasskeysState,
  passkeyAvailability,
  passkeyLoginClick,
  passkeysEvents,
  passkeysHandlers,
  passkeysReducer,
  removePasskey,
  renamePasskey,
  signInWithPasskey,
  startPasskeyLogin,
  startPasskeys,
  type WebAuthn,
} from "../src/auth/passkeys.ts";
import { browserWebAuthn } from "../src/auth/webauthn.ts";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status });
const laptop: Passkey = { id: "a_b", name: "Laptop", createdAt: "2030-01-01T00:00:00.000Z", lastUsedAt: null };
const phone: Passkey = { id: "c/d", name: "Phone", createdAt: "2030-01-02T00:00:00.000Z", lastUsedAt: null };
const ada = { id: 1, username: "ada", role: "admin" as const };

const named = (name: string) => Object.assign(new Error(name), { name });
const webauthn = (overrides: Partial<WebAuthn> = {}): WebAuthn => ({
  supported: () => true,
  create: async () => ({ id: "new", kind: "attestation" }),
  get: async () => ({ id: "a_b", kind: "assertion" }),
  ...overrides,
});

/** A fake server: each route answers `[status, body]`, and every call is kept. */
function server(routes: Record<string, [number, unknown]>) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const [status, body] = routes[`${method} ${url}`] ?? [404, { error: { code: "not_found" } }];
    return json(status, body);
  };
  return { fetch, calls };
}

const ON = { "GET /api/_tansu/passkeys/availability": [200, { enabled: true }] as [number, unknown] };

describe("passkey availability", () => {
  it("is the server's answer, then whether the browser has WebAuthn", async () => {
    expect(await passkeyAvailability(server(ON).fetch, webauthn())).toEqual({ enabled: true });
    expect(await passkeyAvailability(server(ON).fetch, webauthn({ supported: () => false }))).toEqual({
      enabled: false,
      reason: "unsupported_browser",
    });
    const off = server({
      "GET /api/_tansu/passkeys/availability": [200, { enabled: false, reason: "no_public_url" }],
    });
    expect(await passkeyAvailability(off.fetch, webauthn())).toEqual({ enabled: false, reason: "no_public_url" });
    expect(await passkeyAvailability(server({}).fetch, webauthn())).toEqual({ enabled: false, reason: "offline" });
    const down = async () => {
      throw new TypeError("network");
    };
    expect(await passkeyAvailability(down, webauthn())).toEqual({ enabled: false, reason: "offline" });
  });

  it("binds the browser's WebAuthn", () => {
    expect(typeof browserWebAuthn.supported()).toBe("boolean");
    expect(browserWebAuthn.create).toBeTypeOf("function");
    expect(browserWebAuthn.get).toBeTypeOf("function");
  });
});

describe("the passkey ceremonies", () => {
  it("sign in: options, the browser's assertion, then the session's user", async () => {
    const { fetch, calls } = server({
      "POST /api/_tansu/passkeys/login/options": [200, { challenge: "c" }],
      "POST /api/_tansu/passkeys/login": [200, { user: ada }],
    });
    const get = vi.fn(async () => ({ id: "a_b" }));
    expect(await signInWithPasskey(fetch, webauthn({ get }))).toEqual({ ok: true, value: ada });
    expect(get).toHaveBeenCalledWith({ optionsJSON: { challenge: "c" } });
    expect(calls[1]).toEqual({ url: "/api/_tansu/passkeys/login", method: "POST", body: { response: { id: "a_b" } } });
  });

  it("register: options, the browser's credential and the name", async () => {
    const { fetch, calls } = server({
      "POST /api/_tansu/passkeys/register/options": [200, { challenge: "r" }],
      "POST /api/_tansu/passkeys/register": [201, laptop],
    });
    expect(await addPasskey(fetch, webauthn(), "Laptop")).toEqual({ ok: true, value: laptop });
    expect(calls[1]?.body).toEqual({ name: "Laptop", response: { id: "new", kind: "attestation" } });
  });

  it("stop at a refused options request, and name a cancelled or failed ceremony", async () => {
    const refused = server({
      "POST /api/_tansu/passkeys/login/options": [404, { error: { code: "passkeys_disabled" } }],
    });
    expect(await signInWithPasskey(refused.fetch, webauthn())).toEqual({ ok: false, code: "passkeys_disabled" });
    const options = server({ "POST /api/_tansu/passkeys/login/options": [200, { challenge: "c" }] });
    const cancelled = webauthn({ get: () => Promise.reject(named("NotAllowedError")) });
    expect(await signInWithPasskey(options.fetch, cancelled)).toEqual({ ok: false, code: "cancelled" });
    expect(options.calls).toHaveLength(1);
    expect(ceremonyCode(named("AbortError"))).toBe("cancelled");
    expect(ceremonyCode(named("InvalidStateError"))).toBe("failed");
    expect(ceremonyCode("boom")).toBe("failed");
  });

  it("list, rename and remove through the API", async () => {
    const { fetch, calls } = server({
      "GET /api/_tansu/passkeys": [200, { passkeys: [laptop] }],
      "PATCH /api/_tansu/passkeys/c%2Fd": [204, null],
      "DELETE /api/_tansu/passkeys/c%2Fd": [204, null],
    });
    expect(await loadPasskeys(fetch)).toEqual({ ok: true, value: [laptop] });
    expect(await renamePasskey(fetch, "c/d", " Tablet ")).toEqual({ ok: true, value: { id: "c/d", name: "Tablet" } });
    expect(calls[1]?.body).toEqual({ name: " Tablet " });
    expect(await removePasskey(fetch, "c/d")).toEqual({ ok: true, value: "c/d" });
    expect(await removePasskey(fetch, "x")).toEqual({ ok: false, code: "not_found" });
  });
});

const ready = (overrides: Partial<PasskeysState & { phase: "ready" }> = {}): PasskeysState => ({
  phase: "ready",
  passkeys: [laptop, phone],
  busy: false,
  name: "",
  ...overrides,
});

describe("passkeysReducer", () => {
  it("loads the list, says why passkeys are off, or fails", () => {
    const loading: PasskeysState = { phase: "loading" };
    expect(
      passkeysReducer(loading, {
        type: "loaded",
        availability: { enabled: true },
        result: { ok: true, value: [laptop] },
      }),
    ).toEqual({ phase: "ready", passkeys: [laptop], busy: false, name: "" });
    expect(
      passkeysReducer(loading, { type: "loaded", availability: { enabled: false, reason: "insecure_origin" } }),
    ).toEqual({ phase: "off", reason: "insecure_origin" });
    expect(passkeysReducer(loading, { type: "loaded", availability: { enabled: true } })).toEqual({
      phase: "failed",
      code: "unknown",
    });
    expect(passkeysReducer(loading, { type: "busy" })).toBe(loading);
  });

  it("adds, renames and removes, and keeps the last refusal until the next action", () => {
    const added = passkeysReducer(ready({ busy: true, name: "Key" }), {
      type: "added",
      result: { ok: true, value: { ...laptop, id: "k", name: "Key" } },
    });
    expect(added).toMatchObject({ busy: false, name: "" });
    expect((added as { passkeys: Passkey[] }).passkeys.map((p) => p.name)).toEqual(["Laptop", "Phone", "Key"]);

    const renamed = passkeysReducer(ready(), {
      type: "renamed",
      result: { ok: true, value: { id: "c/d", name: "Tab" } },
    });
    expect((renamed as { passkeys: Passkey[] }).passkeys.map((p) => p.name)).toEqual(["Laptop", "Tab"]);
    const removed = passkeysReducer(ready(), { type: "removed", result: { ok: true, value: "a_b" } });
    expect((removed as { passkeys: Passkey[] }).passkeys).toEqual([phone]);

    const failures: PasskeysAction[] = [
      { type: "added", result: { ok: false, code: "cancelled" } },
      { type: "renamed", result: { ok: false, code: "invalid_name" } },
      { type: "removed", result: { ok: false, code: "no_such_passkey" } },
    ];
    for (const action of failures) {
      const refused = passkeysReducer(ready({ busy: true }), action);
      expect(refused).toMatchObject({ busy: false, code: (action as { result: { code: string } }).result.code });
      expect(passkeysReducer(refused, { type: "name", name: "x" })).toMatchObject({ name: "x" });
      expect(passkeysReducer(refused, { type: "busy" })).not.toHaveProperty("code");
    }
  });
});

describe("startPasskeys", () => {
  it("loads the list when passkeys are on, only availability when off, and drops a late answer", async () => {
    const on = server({ ...ON, "GET /api/_tansu/passkeys": [200, { passkeys: [laptop] }] });
    const actions: PasskeysAction[] = [];
    startPasskeys(on.fetch, webauthn(), (action) => actions.push(action));
    await settle();
    expect(actions).toEqual([
      { type: "loaded", availability: { enabled: true }, result: { ok: true, value: [laptop] } },
    ]);

    const off = server({ "GET /api/_tansu/passkeys/availability": [200, { enabled: false, reason: "no_public_url" }] });
    const offActions: PasskeysAction[] = [];
    startPasskeys(off.fetch, webauthn(), (action) => offActions.push(action));
    await settle();
    expect(offActions).toEqual([{ type: "loaded", availability: { enabled: false, reason: "no_public_url" } }]);
    expect(off.calls).toHaveLength(1);

    const late: PasskeysAction[] = [];
    startPasskeys(on.fetch, webauthn(), (action) => late.push(action))();
    await settle();
    expect(late).toEqual([]);
  });

  it("reports a list that cannot load as offline", async () => {
    const actions: PasskeysAction[] = [];
    const fetch = async (url: string) => {
      if (url.endsWith("/availability")) return json(200, { enabled: true });
      throw new TypeError("network");
    };
    startPasskeys(fetch, webauthn(), (action) => actions.push(action));
    await settle();
    expect(actions).toEqual([
      { type: "loaded", availability: { enabled: true }, result: { ok: false, code: "offline" } },
    ]);
  });
});

describe("passkeysEvents", () => {
  it("adds with the trimmed name, refuses an empty one, and runs one action at a time", async () => {
    const { fetch, calls } = server({
      "POST /api/_tansu/passkeys/register/options": [200, { challenge: "r" }],
      "POST /api/_tansu/passkeys/register": [201, laptop],
      "PATCH /api/_tansu/passkeys/a_b": [204, null],
      "DELETE /api/_tansu/passkeys/a_b": [204, null],
    });
    const actions: PasskeysAction[] = [];
    const dispatch = (action: PasskeysAction) => actions.push(action);

    passkeysEvents(ready({ name: "  " }), dispatch, fetch, webauthn()).onAdd();
    expect(actions).toEqual([{ type: "added", result: { ok: false, code: "invalid_name" } }]);

    passkeysEvents(ready({ name: " Laptop " }), dispatch, fetch, webauthn()).onAdd();
    await settle();
    expect(calls[1]?.body).toMatchObject({ name: "Laptop" });
    expect(actions.slice(1)).toEqual([{ type: "busy" }, { type: "added", result: { ok: true, value: laptop } }]);

    const events = passkeysEvents(ready(), dispatch, fetch, webauthn());
    events.onRename("a_b", "Desk");
    events.onRemove("a_b");
    events.onName("N");
    await settle();
    expect(actions.slice(3)).toEqual([
      { type: "busy" },
      { type: "busy" },
      { type: "name", name: "N" },
      { type: "renamed", result: { ok: true, value: { id: "a_b", name: "Desk" } } },
      { type: "removed", result: { ok: true, value: "a_b" } },
    ]);

    const count = calls.length;
    passkeysEvents(ready({ busy: true }), dispatch, fetch, webauthn()).onRemove("a_b");
    passkeysEvents({ phase: "loading" }, dispatch, fetch, webauthn()).onAdd();
    expect(calls).toHaveLength(count);
  });

  it("reports a network failure as offline", async () => {
    const actions: PasskeysAction[] = [];
    const down = async () => {
      throw new TypeError("network");
    };
    passkeysEvents(ready(), (action) => actions.push(action), down, webauthn()).onRemove("a_b");
    await settle();
    expect(actions).toEqual([{ type: "busy" }, { type: "removed", result: { ok: false, code: "offline" } }]);
  });
});

describe("passkeysHandlers", () => {
  it("map DOM events to the events, renaming only to a new, non-empty name", () => {
    const events = { onName: vi.fn(), onAdd: vi.fn(), onRename: vi.fn(), onRemove: vi.fn() };
    const on = passkeysHandlers(events);
    on.name({ target: { value: "Key" } });
    expect(events.onName).toHaveBeenCalledWith("Key");
    const preventDefault = vi.fn();
    on.add({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(events.onAdd).toHaveBeenCalled();

    const submit = (value: unknown) => ({
      preventDefault,
      currentTarget: { elements: { namedItem: () => (value === null ? null : { value }) } },
    });
    for (const value of ["Laptop", "  ", null, 7]) on.rename(laptop)(submit(value));
    expect(events.onRename).not.toHaveBeenCalled();
    on.rename(laptop)(submit(" Desk "));
    expect(events.onRename).toHaveBeenCalledWith("a_b", "Desk");
    on.remove(phone)();
    expect(events.onRemove).toHaveBeenCalledWith("c/d");
  });
});

describe("the login page's passkey button", () => {
  it("appears only when passkeys are on, and drops a late answer", async () => {
    const states: PasskeyLogin[] = [];
    startPasskeyLogin(server(ON).fetch, webauthn(), (state) => states.push(state));
    startPasskeyLogin(server({}).fetch, webauthn(), (state) => states.push(state));
    startPasskeyLogin(server(ON).fetch, webauthn(), (state) => states.push(state))();
    await settle();
    expect(states).toEqual([{ phase: "ready", busy: false }]);
  });

  it("signs in, or shows why not", async () => {
    const ok = server({
      "POST /api/_tansu/passkeys/login/options": [200, { challenge: "c" }],
      "POST /api/_tansu/passkeys/login": [200, { user: ada }],
    });
    const states: PasskeyLogin[] = [];
    const signedIn = vi.fn();
    passkeyLoginClick({ phase: "ready", busy: false }, (s) => states.push(s), ok.fetch, webauthn(), signedIn);
    await settle();
    expect(states).toEqual([{ phase: "ready", busy: true }]);
    expect(signedIn).toHaveBeenCalledWith(ada);

    const refused = server({
      "POST /api/_tansu/passkeys/login/options": [200, { challenge: "c" }],
      "POST /api/_tansu/passkeys/login": [401, { error: { code: "invalid_credentials" } }],
    });
    passkeyLoginClick({ phase: "ready", busy: false }, (s) => states.push(s), refused.fetch, webauthn(), signedIn);
    await settle();
    expect(states.at(-1)).toEqual({ phase: "ready", busy: false, code: "invalid_credentials" });

    const down = async () => {
      throw new TypeError("network");
    };
    passkeyLoginClick({ phase: "ready", busy: false }, (s) => states.push(s), down, webauthn(), signedIn);
    await settle();
    expect(states.at(-1)).toEqual({ phase: "ready", busy: false, code: "offline" });

    const count = states.length;
    passkeyLoginClick({ phase: "hidden" }, (s) => states.push(s), ok.fetch, webauthn(), signedIn);
    passkeyLoginClick({ phase: "ready", busy: true }, (s) => states.push(s), ok.fetch, webauthn(), signedIn);
    expect(states).toHaveLength(count);
  });
});
