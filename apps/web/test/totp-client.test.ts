import { describe, expect, it, vi } from "vitest";
import { expiredTicket, passTicket, submitLogin, submitTotpStep } from "../src/auth/client.ts";
import {
  confirmTotp,
  disableTotp,
  loadTotp,
  qrModules,
  startTotp,
  startTotpStatus,
  type TotpAction,
  type TotpState,
  totpEvents,
  totpHandlers,
  totpReducer,
} from "../src/auth/totp.ts";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status });
const enrolment = { secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://totp/Tansu:ada?secret=JBSWY3DPEHPK3PXP" };
const codes = ["AAAAA-BBBBB", "CCCCC-DDDDD"];

function server(routes: Record<string, [number, unknown]>) {
  const calls: { url: string; body: unknown }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const [status, body] = routes[url] ?? [404, { error: { code: "not_found" } }];
    return json(status, body);
  };
  return { fetch, calls };
}

describe("the login's TOTP step", () => {
  it("turns the password step's answer into a ticket, and the code step into a user", async () => {
    const { fetch, calls } = server({
      "/api/_tansu/login": [200, { secondFactor: "totp", ticket: "T" }],
      "/api/_tansu/login/totp": [200, { user: { id: 1, username: "ada", role: "admin" } }],
    });
    const first = await submitLogin(fetch, "ada", "pw");
    expect(first).toEqual({ ok: false, code: "second_factor", ticket: "T" });
    const keep = vi.fn();
    expect(passTicket(first, keep)).toBe(first);
    expect(keep).toHaveBeenCalledWith("T");
    expect(await submitTotpStep(fetch, "T", "123456")).toMatchObject({ ok: true, user: { username: "ada" } });
    expect(calls[1]?.body).toEqual({ ticket: "T", code: "123456" });
  });

  it("passes other answers through, and goes back on an expired ticket", () => {
    const keep = vi.fn();
    passTicket({ ok: false, code: "invalid_credentials" }, keep);
    passTicket({ ok: true, user: { id: 1, username: "a", role: "viewer" } }, keep);
    expect(keep).not.toHaveBeenCalled();
    const back = vi.fn();
    expiredTicket({ ok: false, code: "invalid_code" }, back);
    expiredTicket({ ok: false, fields: {} }, back);
    expect(back).not.toHaveBeenCalled();
    expiredTicket({ ok: false, code: "invalid_ticket" }, back);
    expect(back).toHaveBeenCalledOnce();
  });
});

describe("the TOTP client", () => {
  it("loads, starts, confirms and turns off through the API", async () => {
    const { fetch, calls } = server({
      "/api/_tansu/totp": [200, { enabled: false, recoveryCodesLeft: 0 }],
      "/api/_tansu/totp/start": [200, enrolment],
      "/api/_tansu/totp/confirm": [200, { recoveryCodes: codes }],
      "/api/_tansu/totp/disable": [204, null],
    });
    expect(await loadTotp(fetch)).toEqual({ ok: true, value: { enabled: false, recoveryCodesLeft: 0 } });
    expect(await startTotp(fetch)).toEqual({ ok: true, value: enrolment });
    expect(await confirmTotp(fetch, "123456")).toEqual({ ok: true, value: codes });
    expect(await disableTotp(fetch, "123456")).toEqual({ ok: true, value: true });
    expect(calls.map((c) => c.body)).toEqual([undefined, {}, { code: "123456" }, { code: "123456" }]);
    expect(await disableTotp(server({}).fetch, "1")).toEqual({ ok: false, code: "not_found" });
  });

  it("encodes the otpauth link as a square QR code", () => {
    const modules = qrModules(enrolment.uri);
    expect(modules.length).toBeGreaterThan(20);
    for (const row of modules) expect(row).toHaveLength(modules.length);
    expect(modules.flat().some(Boolean)).toBe(true);
  });
});

const on = (overrides: Partial<TotpState & { phase: "on" }> = {}): TotpState => ({
  phase: "on",
  recoveryCodesLeft: 10,
  input: "",
  busy: false,
  ...overrides,
});
const enrolling = (overrides: Partial<TotpState & { phase: "enrolling" }> = {}): TotpState => ({
  phase: "enrolling",
  enrolment,
  input: "",
  busy: false,
  ...overrides,
});

describe("totpReducer", () => {
  it("walks off → enrolling → codes → on → off", () => {
    let state: TotpState = { phase: "loading" };
    state = totpReducer(state, {
      type: "loaded",
      result: { ok: true, value: { enabled: false, recoveryCodesLeft: 0 } },
    });
    expect(state).toEqual({ phase: "off", busy: false });
    state = totpReducer(state, { type: "busy" });
    state = totpReducer(state, { type: "started", result: { ok: true, value: enrolment } });
    expect(state).toEqual(enrolling());
    state = totpReducer(state, { type: "input", value: "123456" });
    state = totpReducer(state, { type: "confirmed", result: { ok: true, value: codes } });
    expect(state).toEqual({ phase: "codes", recoveryCodes: codes });
    state = totpReducer(state, { type: "done" });
    expect(state).toEqual(on({ recoveryCodesLeft: 2 }));
    state = totpReducer(state, { type: "disabled", result: { ok: true, value: true } });
    expect(state).toEqual({ phase: "off", busy: false });
  });

  it("loads an enabled status or a failure, and keeps refusals until the next try", () => {
    const loading: TotpState = { phase: "loading" };
    expect(
      totpReducer(loading, { type: "loaded", result: { ok: true, value: { enabled: true, recoveryCodesLeft: 3 } } }),
    ).toEqual(on({ recoveryCodesLeft: 3 }));
    expect(totpReducer(loading, { type: "loaded", result: { ok: false, code: "offline" } })).toEqual({
      phase: "failed",
      code: "offline",
    });
    expect(totpReducer({ phase: "off", busy: true }, { type: "started", result: { ok: false, code: "x" } })).toEqual({
      phase: "off",
      busy: false,
      code: "x",
    });
    const refused = totpReducer(enrolling({ busy: true, input: "1" }), {
      type: "confirmed",
      result: { ok: false, code: "invalid_code" },
    });
    expect(refused).toEqual(enrolling({ code: "invalid_code" }));
    expect(totpReducer(refused, { type: "busy" })).toEqual(enrolling({ busy: true }));
    expect(totpReducer(on({ busy: true }), { type: "disabled", result: { ok: false, code: "invalid_code" } })).toEqual(
      on({ code: "invalid_code" }),
    );
    expect(totpReducer(enrolling(), { type: "cancel" })).toEqual({ phase: "off", busy: false });
  });

  it("ignores actions that do not fit the phase", () => {
    const codesState: TotpState = { phase: "codes", recoveryCodes: codes };
    const actions: TotpAction[] = [
      { type: "busy" },
      { type: "input", value: "1" },
      { type: "started", result: { ok: true, value: enrolment } },
      { type: "confirmed", result: { ok: true, value: codes } },
      { type: "disabled", result: { ok: true, value: true } },
      { type: "cancel" },
    ];
    for (const action of actions) expect(totpReducer(codesState, action), action.type).toBe(codesState);
    expect(totpReducer(on(), { type: "done" })).toEqual(on());
  });
});

describe("startTotpStatus", () => {
  it("dispatches the status, offline on a network failure, and drops a late answer", async () => {
    const actions: TotpAction[] = [];
    startTotpStatus(server({ "/api/_tansu/totp": [200, { enabled: true, recoveryCodesLeft: 1 }] }).fetch, (a) =>
      actions.push(a),
    );
    startTotpStatus(
      async () => {
        throw new TypeError("network");
      },
      (a) => actions.push(a),
    );
    startTotpStatus(server({}).fetch, (a) => actions.push(a))();
    await settle();
    expect(actions).toHaveLength(2);
    expect(actions).toContainEqual({
      type: "loaded",
      result: { ok: true, value: { enabled: true, recoveryCodesLeft: 1 } },
    });
    expect(actions).toContainEqual({ type: "loaded", result: { ok: false, code: "offline" } });
  });
});

describe("totpEvents and totpHandlers", () => {
  it("start, confirm and turn off with the trimmed input, one request at a time", async () => {
    const { fetch, calls } = server({
      "/api/_tansu/totp/start": [200, enrolment],
      "/api/_tansu/totp/confirm": [200, { recoveryCodes: codes }],
      "/api/_tansu/totp/disable": [204, null],
    });
    const actions: TotpAction[] = [];
    const dispatch = (a: TotpAction) => actions.push(a);
    totpEvents({ phase: "off", busy: false }, dispatch, fetch).onStart();
    totpEvents(enrolling({ input: " 123456 " }), dispatch, fetch).onConfirm();
    totpEvents(on({ input: "AAAAA-BBBBB" }), dispatch, fetch).onDisable();
    await settle();
    expect(calls.map((c) => c.body)).toEqual([{}, { code: "123456" }, { code: "AAAAA-BBBBB" }]);
    expect(
      actions
        .filter((a) => a.type !== "busy")
        .map((a) => a.type)
        .sort(),
    ).toEqual(["confirmed", "disabled", "started"]);

    const count = calls.length;
    totpEvents(enrolling({ input: "" }), dispatch, fetch).onConfirm();
    totpEvents(on({ input: "1", busy: true }), dispatch, fetch).onDisable();
    totpEvents(on(), dispatch, fetch).onStart();
    expect(calls).toHaveLength(count);

    const events = totpEvents(enrolling(), dispatch, fetch);
    events.onInput("9");
    events.onCancel();
    events.onDone();
    expect(actions.slice(-3)).toEqual([{ type: "input", value: "9" }, { type: "cancel" }, { type: "done" }]);
  });

  it("report a network failure as offline", async () => {
    const actions: TotpAction[] = [];
    const down = async () => {
      throw new TypeError("network");
    };
    totpEvents({ phase: "off", busy: false }, (a) => actions.push(a), down).onStart();
    await settle();
    expect(actions).toEqual([{ type: "busy" }, { type: "started", result: { ok: false, code: "offline" } }]);
  });

  it("map DOM events", () => {
    const events = {
      onStart: vi.fn(),
      onInput: vi.fn(),
      onConfirm: vi.fn(),
      onDisable: vi.fn(),
      onCancel: vi.fn(),
      onDone: vi.fn(),
    };
    const handlers = totpHandlers(events);
    handlers.input({ target: { value: "12" } });
    const preventDefault = vi.fn();
    handlers.confirm({ preventDefault });
    handlers.disable({ preventDefault });
    expect(events.onInput).toHaveBeenCalledWith("12");
    expect(events.onConfirm).toHaveBeenCalled();
    expect(events.onDisable).toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalledTimes(2);
  });
});
