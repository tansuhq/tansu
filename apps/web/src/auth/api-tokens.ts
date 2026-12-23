import type { Result } from "./passkeys.ts";

// Settings → Account's tokens for AI assistants (M8-01): list, create, see
// once, revoke, through /api/_tansu/tokens. The state moves through
// `tokensReducer`.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type ApiToken = {
  id: number;
  name: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
};
export type NewApiToken = ApiToken & { token: string };

/** How long a token may last, as the form's choices; null is until it is revoked. */
export const TOKEN_DAYS = [
  { days: 30, label: "for30" },
  { days: 90, label: "for90" },
  { days: 365, label: "for365" },
  { days: null, label: "forever" },
] as const;
export type TokenDays = (typeof TOKEN_DAYS)[number]["days"];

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

export const loadTokens = async (fetch: Fetch) =>
  answer(await fetch("/api/_tansu/tokens", READ), (body) => body.tokens as ApiToken[]);
export const createToken = async (fetch: Fetch, name: string, days: TokenDays) =>
  answer(await fetch("/api/_tansu/tokens", write("POST", { name, days })), (body) => body as unknown as NewApiToken);
export const revokeToken = async (fetch: Fetch, id: number) =>
  answer(await fetch(`/api/_tansu/tokens/${id}`, write("DELETE", {})), () => id);

export type TokensState =
  | { phase: "loading" }
  | { phase: "failed"; code: string }
  | {
      phase: "ready";
      tokens: ApiToken[];
      name: string;
      days: TokenDays;
      busy: boolean;
      /** The token just made, until the user says it is copied. */
      fresh?: { name: string; token: string };
      code?: string;
    };

export type TokensAction =
  | { type: "loaded"; result: Result<ApiToken[]> }
  | { type: "name"; name: string }
  | { type: "days"; days: TokenDays }
  | { type: "busy" }
  | { type: "created"; result: Result<NewApiToken> }
  | { type: "revoked"; result: Result<number> }
  | { type: "copied" };

export function tokensReducer(state: TokensState, action: TokensAction): TokensState {
  if (action.type === "loaded")
    return action.result.ok
      ? { phase: "ready", tokens: action.result.value, name: "", days: 90, busy: false }
      : { phase: "failed", code: action.result.code };
  if (state.phase !== "ready") return state;
  const { code: _, ...rest } = state;
  switch (action.type) {
    case "name":
      return { ...state, name: action.name };
    case "days":
      return { ...state, days: action.days };
    case "busy":
      return { ...rest, busy: true };
    case "created": {
      if (!action.result.ok) return { ...rest, busy: false, code: action.result.code };
      const { token, ...made } = action.result.value;
      return { ...rest, busy: false, name: "", tokens: [...state.tokens, made], fresh: { name: made.name, token } };
    }
    case "revoked": {
      if (!action.result.ok) return { ...rest, busy: false, code: action.result.code };
      const id = action.result.value;
      return { ...rest, busy: false, tokens: state.tokens.filter((token) => token.id !== id) };
    }
    case "copied": {
      const { fresh: _fresh, ...copied } = rest;
      return copied;
    }
  }
}

/** Loads the list into `dispatch`; the returned function drops a late answer. */
export function startTokens(fetch: Fetch, dispatch: (action: TokensAction) => void): () => void {
  let live = true;
  loadTokens(fetch).then(
    (result) => live && dispatch({ type: "loaded", result }),
    () => live && dispatch({ type: "loaded", result: { ok: false, code: "offline" } }),
  );
  return () => {
    live = false;
  };
}

type Submit = { preventDefault(): void };
type Target = { target: { value: string } };

/** What each control of the block does, as the DOM handlers the view attaches; one request at a time. */
export function tokensHandlers(state: TokensState, dispatch: (action: TokensAction) => void, fetch: Fetch) {
  const run = <T>(send: () => Promise<Result<T>>, done: (result: Result<T>) => TokensAction) => {
    if (state.phase !== "ready" || state.busy) return;
    dispatch({ type: "busy" });
    send().then(
      (result) => dispatch(done(result)),
      () => dispatch(done({ ok: false, code: "offline" })),
    );
  };
  return {
    name: (event: Target) => dispatch({ type: "name", name: event.target.value }),
    days: (event: Target) => {
      const choice = TOKEN_DAYS.find(({ days }) => String(days) === event.target.value);
      if (choice) dispatch({ type: "days", days: choice.days });
    },
    create: (event: Submit) => {
      event.preventDefault();
      if (state.phase !== "ready") return;
      const name = state.name.trim();
      if (!name) return dispatch({ type: "created", result: { ok: false, code: "invalid_name" } });
      run(
        () => createToken(fetch, name, state.days),
        (result) => ({ type: "created", result }),
      );
    },
    revoke: (id: number) => () =>
      run(
        () => revokeToken(fetch, id),
        (result) => ({ type: "revoked", result }),
      ),
    copied: () => dispatch({ type: "copied" }),
  };
}
export type TokensHandlers = ReturnType<typeof tokensHandlers>;
