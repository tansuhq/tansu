import { encode } from "uqr";

// TOTP in Settings → Account (M2-04): turn it on with a QR code and a
// confirmation code, see the recovery codes once, turn it off with a code,
// through /api/_tansu/totp. The state moves through `totpReducer`.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Result<T> = { ok: true; value: T } | { ok: false; code: string };

const READ = { credentials: "same-origin" as const, headers: { accept: "application/json" } };
const post = (body: unknown): RequestInit => ({
  method: "POST",
  credentials: "same-origin",
  headers: { "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify(body),
});

async function answer<T>(response: Response, pick: (body: Record<string, unknown>) => T): Promise<Result<T>> {
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown> & { error?: { code?: string } };
  return response.ok ? { ok: true, value: pick(body) } : { ok: false, code: body.error?.code ?? "unknown" };
}

export type TotpStatus = { enabled: boolean; recoveryCodesLeft: number };
export type Enrolment = { secret: string; uri: string };

export const loadTotp = async (fetch: Fetch) =>
  answer(await fetch("/api/_tansu/totp", READ), (body) => body as unknown as TotpStatus);
export const startTotp = async (fetch: Fetch) =>
  answer(await fetch("/api/_tansu/totp/start", post({})), (body) => body as unknown as Enrolment);
export const confirmTotp = async (fetch: Fetch, code: string) =>
  answer(await fetch("/api/_tansu/totp/confirm", post({ code })), (body) => body.recoveryCodes as string[]);
export const disableTotp = async (fetch: Fetch, code: string) =>
  answer(await fetch("/api/_tansu/totp/disable", post({ code })), () => true as const);

/** The QR code's modules, row by row: true is dark. */
export const qrModules = (text: string): boolean[][] => encode(text, { ecc: "M", border: 2 }).data;

export type TotpState =
  | { phase: "loading" }
  | { phase: "failed"; code: string }
  | { phase: "off"; busy: boolean; code?: string }
  | { phase: "enrolling"; enrolment: Enrolment; input: string; busy: boolean; code?: string }
  | { phase: "codes"; recoveryCodes: string[] }
  | { phase: "on"; recoveryCodesLeft: number; input: string; busy: boolean; code?: string };

export type TotpAction =
  | { type: "loaded"; result: Result<TotpStatus> }
  | { type: "busy" }
  | { type: "input"; value: string }
  | { type: "started"; result: Result<Enrolment> }
  | { type: "confirmed"; result: Result<string[]> }
  | { type: "disabled"; result: Result<true> }
  | { type: "cancel" }
  | { type: "done" };

export function totpReducer(state: TotpState, action: TotpAction): TotpState {
  switch (action.type) {
    case "loaded":
      if (!action.result.ok) return { phase: "failed", code: action.result.code };
      return action.result.value.enabled
        ? { phase: "on", recoveryCodesLeft: action.result.value.recoveryCodesLeft, input: "", busy: false }
        : { phase: "off", busy: false };
    case "busy":
      return state.phase === "off" || state.phase === "enrolling" || state.phase === "on"
        ? { ...withoutCode(state), busy: true }
        : state;
    case "input":
      return state.phase === "enrolling" || state.phase === "on" ? { ...state, input: action.value } : state;
    case "started":
      if (state.phase !== "off") return state;
      return action.result.ok
        ? { phase: "enrolling", enrolment: action.result.value, input: "", busy: false }
        : { phase: "off", busy: false, code: action.result.code };
    case "confirmed":
      if (state.phase !== "enrolling") return state;
      return action.result.ok
        ? { phase: "codes", recoveryCodes: action.result.value }
        : { ...state, busy: false, input: "", code: action.result.code };
    case "disabled":
      if (state.phase !== "on") return state;
      return action.result.ok
        ? { phase: "off", busy: false }
        : { ...state, busy: false, input: "", code: action.result.code };
    case "cancel":
      return state.phase === "enrolling" ? { phase: "off", busy: false } : state;
    case "done":
      return state.phase === "codes"
        ? { phase: "on", recoveryCodesLeft: state.recoveryCodes.length, input: "", busy: false }
        : state;
  }
}

function withoutCode<T extends { code?: string }>(state: T): T {
  const { code: _, ...rest } = state;
  return rest as T;
}

/** Loads the status into `dispatch`; the returned function drops a late answer. */
export function startTotpStatus(fetch: Fetch, dispatch: (action: TotpAction) => void): () => void {
  let live = true;
  loadTotp(fetch).then(
    (result) => live && dispatch({ type: "loaded", result }),
    () => live && dispatch({ type: "loaded", result: { ok: false, code: "offline" } }),
  );
  return () => {
    live = false;
  };
}

export type TotpEvents = {
  onStart: () => void;
  onInput: (value: string) => void;
  onConfirm: () => void;
  onDisable: () => void;
  onCancel: () => void;
  onDone: () => void;
};

const busy = (state: TotpState) => "busy" in state && state.busy;

/** What each control of the TOTP block does; one request at a time. */
export function totpEvents(state: TotpState, dispatch: (action: TotpAction) => void, fetch: Fetch): TotpEvents {
  const run = <T>(send: () => Promise<Result<T>>, done: (result: Result<T>) => TotpAction) => {
    if (busy(state)) return;
    dispatch({ type: "busy" });
    send().then(
      (result) => dispatch(done(result)),
      () => dispatch(done({ ok: false, code: "offline" })),
    );
  };
  const input = state.phase === "enrolling" || state.phase === "on" ? state.input.trim() : "";
  return {
    onStart: () =>
      state.phase === "off" &&
      run(
        () => startTotp(fetch),
        (result) => ({ type: "started", result }),
      ),
    onInput: (value) => dispatch({ type: "input", value }),
    onConfirm: () =>
      state.phase === "enrolling" &&
      input !== "" &&
      run(
        () => confirmTotp(fetch, input),
        (result) => ({ type: "confirmed", result }),
      ),
    onDisable: () =>
      state.phase === "on" &&
      input !== "" &&
      run(
        () => disableTotp(fetch, input),
        (result) => ({ type: "disabled", result }),
      ),
    onCancel: () => dispatch({ type: "cancel" }),
    onDone: () => dispatch({ type: "done" }),
  };
}

/** The DOM handlers the view attaches, so they are tested without a DOM. */
export function totpHandlers(events: TotpEvents) {
  const submit = (then: () => void) => (event: { preventDefault(): void }) => {
    event.preventDefault();
    then();
  };
  return {
    input: (event: { target: { value: string } }) => events.onInput(event.target.value),
    confirm: submit(events.onConfirm),
    disable: submit(events.onDisable),
  };
}
