import type { SessionUser } from "./client.ts";

// Passkeys in the shell (M2-03): the login page's "sign in with a passkey"
// and Settings → Account's list, add, rename and remove, through
// /api/_tansu/passkeys. The browser half of WebAuthn comes in as `WebAuthn`
// (@simplewebauthn/browser in the page), so tests pass a fake one.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** What the page needs from the browser: the two ceremonies, and whether it has WebAuthn at all. */
export type WebAuthn = {
  supported: () => boolean;
  create: (options: { optionsJSON: never }) => Promise<unknown>;
  get: (options: { optionsJSON: never }) => Promise<unknown>;
};

export type Availability =
  | { enabled: true }
  | { enabled: false; reason: "no_public_url" | "insecure_origin" | "unsupported_browser" | "offline" };

export type Passkey = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

export type Result<T> = { ok: true; value: T } | { ok: false; code: string };

const READ = { credentials: "same-origin" as const, headers: { accept: "application/json" } };
const write = (method: string, body: unknown): RequestInit => ({
  method,
  credentials: "same-origin",
  headers: { "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify(body),
});

async function answer<T>(response: Response, pick: (body: Record<string, unknown>) => T): Promise<Result<T>> {
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown> & { error?: { code?: string } };
  return response.ok ? { ok: true, value: pick(body) } : { ok: false, code: body.error?.code ?? "unknown" };
}

/** A ceremony the user cancelled or the browser refused answers this code; anything else is "failed". */
export const ceremonyCode = (error: unknown): string =>
  error instanceof Error && ["NotAllowedError", "AbortError"].includes(error.name) ? "cancelled" : "failed";

/** Whether the server offers passkeys and this browser can use them, and why not. */
export async function passkeyAvailability(fetch: Fetch, webauthn: WebAuthn): Promise<Availability> {
  try {
    const response = await fetch("/api/_tansu/passkeys/availability", READ);
    if (!response.ok) return { enabled: false, reason: "offline" };
    const body = (await response.json()) as Availability;
    if (!body.enabled) return body;
    return webauthn.supported() ? { enabled: true } : { enabled: false, reason: "unsupported_browser" };
  } catch {
    return { enabled: false, reason: "offline" };
  }
}

/** Runs one ceremony: options from `optionsUrl`, the browser's answer posted to `url` with `extra`. */
async function ceremony<T>(
  fetch: Fetch,
  run: WebAuthn["create"],
  optionsUrl: string,
  url: string,
  extra: Record<string, unknown>,
  pick: (body: Record<string, unknown>) => T,
): Promise<Result<T>> {
  const options = await answer(await fetch(optionsUrl, write("POST", {})), (body) => body);
  if (!options.ok) return options;
  let response: unknown;
  try {
    response = await run({ optionsJSON: options.value as never });
  } catch (error) {
    return { ok: false, code: ceremonyCode(error) };
  }
  return answer(await fetch(url, write("POST", { ...extra, response })), pick);
}

/** The login page's passkey sign-in: the user the new session belongs to. */
export const signInWithPasskey = (fetch: Fetch, webauthn: WebAuthn) =>
  ceremony(
    fetch,
    webauthn.get,
    "/api/_tansu/passkeys/login/options",
    "/api/_tansu/passkeys/login",
    {},
    (body) => body.user as SessionUser,
  );

export const addPasskey = (fetch: Fetch, webauthn: WebAuthn, name: string) =>
  ceremony(
    fetch,
    webauthn.create,
    "/api/_tansu/passkeys/register/options",
    "/api/_tansu/passkeys/register",
    { name },
    (body) => body as unknown as Passkey,
  );

export const loadPasskeys = async (fetch: Fetch) =>
  answer(await fetch("/api/_tansu/passkeys", READ), (body) => body.passkeys as Passkey[]);

const passkeyPath = (id: string) => `/api/_tansu/passkeys/${encodeURIComponent(id)}`;

export const renamePasskey = async (fetch: Fetch, id: string, name: string) =>
  answer(await fetch(passkeyPath(id), write("PATCH", { name })), () => ({ id, name: name.trim() }));

export const removePasskey = async (fetch: Fetch, id: string) =>
  answer(await fetch(passkeyPath(id), write("DELETE", {})), () => id);

// Settings → Account's state.

export type PasskeysState =
  | { phase: "loading" }
  | { phase: "off"; reason: Exclude<Availability, { enabled: true }>["reason"] }
  | { phase: "failed"; code: string }
  | { phase: "ready"; passkeys: Passkey[]; busy: boolean; name: string; code?: string };

export type PasskeysAction =
  | { type: "loaded"; availability: Availability; result?: Result<Passkey[]> }
  | { type: "name"; name: string }
  | { type: "busy" }
  | { type: "added"; result: Result<Passkey> }
  | { type: "renamed"; result: Result<{ id: string; name: string }> }
  | { type: "removed"; result: Result<string> };

export function passkeysReducer(state: PasskeysState, action: PasskeysAction): PasskeysState {
  if (action.type === "loaded") {
    if (!action.availability.enabled) return { phase: "off", reason: action.availability.reason };
    const result = action.result ?? { ok: false, code: "unknown" };
    return result.ok
      ? { phase: "ready", passkeys: result.value, busy: false, name: "" }
      : { phase: "failed", code: result.code };
  }
  if (state.phase !== "ready") return state;
  const { code: _, ...rest } = state;
  switch (action.type) {
    case "name":
      return { ...state, name: action.name };
    case "busy":
      return { ...rest, busy: true };
    case "added":
      return action.result.ok
        ? { ...rest, busy: false, name: "", passkeys: [...state.passkeys, action.result.value] }
        : { ...rest, busy: false, code: action.result.code };
    case "renamed": {
      if (!action.result.ok) return { ...rest, busy: false, code: action.result.code };
      const { id, name } = action.result.value;
      return { ...rest, busy: false, passkeys: state.passkeys.map((p) => (p.id === id ? { ...p, name } : p)) };
    }
    case "removed": {
      if (!action.result.ok) return { ...rest, busy: false, code: action.result.code };
      const id = action.result.value;
      return { ...rest, busy: false, passkeys: state.passkeys.filter((p) => p.id !== id) };
    }
  }
}

/** Loads availability and, when on, the list; the returned function drops a late answer. */
export function startPasskeys(
  fetch: Fetch,
  webauthn: WebAuthn,
  dispatch: (action: PasskeysAction) => void,
): () => void {
  let live = true;
  (async (): Promise<PasskeysAction> => {
    const availability = await passkeyAvailability(fetch, webauthn);
    if (!availability.enabled) return { type: "loaded", availability };
    return { type: "loaded", availability, result: await loadPasskeys(fetch) };
  })().then(
    (action) => live && dispatch(action),
    () => live && dispatch({ type: "loaded", availability: { enabled: true }, result: { ok: false, code: "offline" } }),
  );
  return () => {
    live = false;
  };
}

function act<T>(
  state: PasskeysState,
  dispatch: (action: PasskeysAction) => void,
  send: () => Promise<Result<T>>,
  done: (result: Result<T>) => PasskeysAction,
): void {
  if (state.phase !== "ready" || state.busy) return;
  dispatch({ type: "busy" });
  send().then(
    (result) => dispatch(done(result)),
    () => dispatch(done({ ok: false, code: "offline" })),
  );
}

export type PasskeysEvents = {
  onName: (name: string) => void;
  onAdd: () => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
};

/** What each control of Settings → Account does. */
export function passkeysEvents(
  state: PasskeysState,
  dispatch: (action: PasskeysAction) => void,
  fetch: Fetch,
  webauthn: WebAuthn,
): PasskeysEvents {
  return {
    onName: (name) => dispatch({ type: "name", name }),
    onAdd: () => {
      if (state.phase !== "ready") return;
      const name = state.name.trim();
      if (!name) {
        dispatch({ type: "added", result: { ok: false, code: "invalid_name" } });
        return;
      }
      act(
        state,
        dispatch,
        () => addPasskey(fetch, webauthn, name),
        (result) => ({ type: "added", result }),
      );
    },
    onRename: (id, name) =>
      act(
        state,
        dispatch,
        () => renamePasskey(fetch, id, name),
        (result) => ({ type: "renamed", result }),
      ),
    onRemove: (id) =>
      act(
        state,
        dispatch,
        () => removePasskey(fetch, id),
        (result) => ({ type: "removed", result }),
      ),
  };
}

type Target<T> = { target: T };

type Submit = { preventDefault(): void; currentTarget: { elements: { namedItem(name: string): unknown } } };

/** The DOM handlers the view attaches, so they are tested without a DOM. */
export function passkeysHandlers(events: PasskeysEvents) {
  return {
    name: (event: Target<{ value: string }>) => events.onName(event.target.value),
    add: (event: { preventDefault(): void }) => {
      event.preventDefault();
      events.onAdd();
    },
    /** Each row is a small form whose `name` input holds the new name. */
    rename: (passkey: Passkey) => (event: Submit) => {
      event.preventDefault();
      const input = event.currentTarget.elements.namedItem("name") as { value?: unknown } | null;
      const name = typeof input?.value === "string" ? input.value.trim() : "";
      if (name !== "" && name !== passkey.name) events.onRename(passkey.id, name);
    },
    remove: (passkey: Passkey) => () => events.onRemove(passkey.id),
  };
}

// The login page's button: hidden while passkeys are off, so the reason
// lives in Settings → Account; one ceremony at a time.

export type PasskeyLogin = { phase: "hidden" } | { phase: "ready"; busy: boolean; code?: string };

/** Shows the button once the server and the browser both offer passkeys; the returned function drops a late answer. */
export function startPasskeyLogin(fetch: Fetch, webauthn: WebAuthn, set: (state: PasskeyLogin) => void): () => void {
  let live = true;
  void passkeyAvailability(fetch, webauthn).then(
    (availability) => live && availability.enabled && set({ phase: "ready", busy: false }),
  );
  return () => {
    live = false;
  };
}

/** Runs the sign-in ceremony from the button; `signedIn` takes the user on success. */
export function passkeyLoginClick(
  state: PasskeyLogin,
  set: (state: PasskeyLogin) => void,
  fetch: Fetch,
  webauthn: WebAuthn,
  signedIn: (user: SessionUser) => void,
): void {
  if (state.phase !== "ready" || state.busy) return;
  set({ phase: "ready", busy: true });
  signInWithPasskey(fetch, webauthn).then(
    (result) => (result.ok ? signedIn(result.value) : set({ phase: "ready", busy: false, code: result.code })),
    () => set({ phase: "ready", busy: false, code: "offline" }),
  );
}
