import { describe, expect, it, vi } from "vitest";
import {
  act,
  changeUser,
  createInvite,
  inviteLink,
  type ListedUser,
  loadUsers,
  startUsers,
  type UsersState,
  usersEvents,
  usersHandlers,
  usersReducer,
} from "../src/settings/users.ts";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const ada: ListedUser = { id: 1, username: "ada", role: "admin", disabled: false };
const eve: ListedUser = { id: 2, username: "eve", role: "editor", disabled: false };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const ready = (overrides: Partial<UsersState & { phase: "ready" }> = {}): UsersState => ({
  phase: "ready",
  users: [ada, eve],
  busy: false,
  ...overrides,
});

describe("the users client", () => {
  it("loads, changes and invites through the API", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const fetch = async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      if (url === "/api/_tansu/users") return json(200, { users: [ada, eve] });
      if (url === "/api/_tansu/users/2") return json(200, { user: { ...eve, role: "viewer" } });
      return json(201, { token: "t/k", role: "viewer", expiresAt: "2030-01-08T00:00:00.000Z" });
    };
    expect(await loadUsers(fetch)).toEqual({ ok: true, value: [ada, eve] });
    expect(await changeUser(fetch, 2, { role: "viewer" })).toEqual({ ok: true, value: { ...eve, role: "viewer" } });
    expect(calls[1]?.[1]).toMatchObject({ method: "PATCH", body: '{"role":"viewer"}' });
    expect(await createInvite(fetch, "viewer", "https://t.example")).toEqual({
      ok: true,
      value: { link: "https://t.example/invite/t%2Fk", role: "viewer", expiresAt: "2030-01-08T00:00:00.000Z" },
    });
    expect(calls[2]?.[1]).toMatchObject({ method: "POST", body: '{"role":"viewer"}' });
  });

  it("returns the server's error code, or unknown", async () => {
    expect(await changeUser(async () => json(409, { error: { code: "last_admin" } }), 1, { role: "viewer" })).toEqual({
      ok: false,
      code: "last_admin",
    });
    expect(await loadUsers(async () => new Response("nope", { status: 500 }))).toEqual({ ok: false, code: "unknown" });
  });

  it("builds an invite link", () => {
    expect(inviteLink("http://localhost:7070", "abc")).toBe("http://localhost:7070/invite/abc");
  });
});

describe("usersReducer", () => {
  it("loads the list, or fails with a code", () => {
    expect(usersReducer({ phase: "loading" }, { type: "loaded", result: { ok: true, value: [ada] } })).toEqual({
      phase: "ready",
      users: [ada],
      busy: false,
    });
    expect(usersReducer({ phase: "loading" }, { type: "loaded", result: { ok: false, code: "forbidden" } })).toEqual({
      phase: "failed",
      code: "forbidden",
    });
  });

  it("replaces a changed user, keeps the list on a refusal, and clears the last error", () => {
    const busy = usersReducer(ready({ code: "last_admin" }), { type: "busy" });
    expect(busy).toEqual(ready({ busy: true }));
    const changed = usersReducer(busy, { type: "changed", result: { ok: true, value: { ...eve, disabled: true } } });
    expect(changed).toEqual(ready({ users: [ada, { ...eve, disabled: true }] }));
    expect(usersReducer(busy, { type: "changed", result: { ok: false, code: "last_admin" } })).toEqual(
      ready({ code: "last_admin" }),
    );
  });

  it("shows a new invite, or why there is none", () => {
    const invite = { link: "x", role: "viewer" as const, expiresAt: "y" };
    expect(usersReducer(ready(), { type: "invited", result: { ok: true, value: invite } })).toEqual(ready({ invite }));
    expect(usersReducer(ready(), { type: "invited", result: { ok: false, code: "offline" } })).toEqual(
      ready({ code: "offline" }),
    );
  });

  it("ignores changes before the list is there", () => {
    expect(usersReducer({ phase: "loading" }, { type: "busy" })).toEqual({ phase: "loading" });
  });
});

describe("startUsers and act", () => {
  it("dispatches the list, offline on a network error, and nothing after cancel", async () => {
    const dispatch = vi.fn();
    startUsers(async () => json(200, { users: [] }), dispatch);
    await settle();
    expect(dispatch).toHaveBeenCalledWith({ type: "loaded", result: { ok: true, value: [] } });
    const offline = vi.fn();
    startUsers(async () => Promise.reject(new TypeError("down")), offline);
    await settle();
    expect(offline).toHaveBeenCalledWith({ type: "loaded", result: { ok: false, code: "offline" } });
    const late = vi.fn();
    startUsers(async () => json(200, { users: [] }), late)();
    await settle();
    expect(late).not.toHaveBeenCalled();
  });

  it("runs one action at a time and reports its result", async () => {
    const dispatch = vi.fn();
    const done = (result: { ok: true; value: ListedUser } | { ok: false; code: string }) =>
      ({ type: "changed", result }) as const;
    act(ready(), dispatch, async () => ({ ok: true as const, value: eve }), done);
    await settle();
    expect(dispatch.mock.calls).toEqual([[{ type: "busy" }], [{ type: "changed", result: { ok: true, value: eve } }]]);
    const ignored = vi.fn();
    act(ready({ busy: true }), ignored, async () => ({ ok: true as const, value: eve }), done);
    act({ phase: "loading" }, ignored, async () => ({ ok: true as const, value: eve }), done);
    expect(ignored).not.toHaveBeenCalled();
    const failing = vi.fn();
    act(ready(), failing, () => Promise.reject(new TypeError("down")), done);
    await settle();
    expect(failing).toHaveBeenLastCalledWith({ type: "changed", result: { ok: false, code: "offline" } });
  });
});

describe("usersEvents and usersHandlers", () => {
  it("send each control's action through the API", async () => {
    const calls: [string, string | undefined][] = [];
    const fetch = async (url: string, init?: RequestInit) => {
      calls.push([url, init?.body as string | undefined]);
      return url.endsWith("invites")
        ? json(201, { token: "abc", role: "editor", expiresAt: "z" })
        : json(200, { user: eve });
    };
    const dispatch = vi.fn();
    const events = usersEvents(ready(), dispatch, fetch, "http://o");
    const chosen = vi.fn();
    const on = usersHandlers(events, chosen);
    on.role(2)({ target: { value: "viewer" } });
    await settle();
    on.toggle(2, false)();
    await settle();
    const preventDefault = vi.fn();
    on.invite("editor")({ preventDefault });
    await settle();
    expect(preventDefault).toHaveBeenCalled();
    expect(calls).toEqual([
      ["/api/_tansu/users/2", '{"role":"viewer"}'],
      ["/api/_tansu/users/2", '{"disabled":true}'],
      ["/api/_tansu/users/invites", '{"role":"editor"}'],
    ]);
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "invited",
      result: { ok: true, value: { link: "http://o/invite/abc", role: "editor", expiresAt: "z" } },
    });
    on.inviteRole({ target: { value: "admin" } });
    expect(chosen).toHaveBeenCalledWith("admin");
    const select = vi.fn();
    on.selectAll({ target: { select } });
    expect(select).toHaveBeenCalled();
  });
});
