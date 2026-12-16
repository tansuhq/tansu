import type { SessionUser } from "../auth/client.ts";

// Settings → Users (M2-02): the admin's list of accounts, role changes,
// disable and enable, and one-time invite links, through /api/_tansu/users.
// The state moves through `usersReducer`, so the page only wires events.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Role = SessionUser["role"];

export type ListedUser = { id: number; username: string; role: Role; disabled: boolean };
export type Invite = { link: string; role: Role; expiresAt: string };

const READ = { credentials: "same-origin" as const, headers: { accept: "application/json" } };
const write = (method: string, body: unknown): RequestInit => ({
  method,
  credentials: "same-origin",
  headers: { "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify(body),
});

type Result<T> = { ok: true; value: T } | { ok: false; code: string };

async function answer<T>(response: Response, pick: (body: Record<string, unknown>) => T): Promise<Result<T>> {
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown> & { error?: { code?: string } };
  return response.ok ? { ok: true, value: pick(body) } : { ok: false, code: body.error?.code ?? "unknown" };
}

export const loadUsers = async (fetch: Fetch) =>
  answer(await fetch("/api/_tansu/users", READ), (body) => body.users as ListedUser[]);

export const changeUser = async (fetch: Fetch, id: number, change: { role?: Role; disabled?: boolean }) =>
  answer(await fetch(`/api/_tansu/users/${id}`, write("PATCH", change)), (body) => body.user as ListedUser);

/** The link an invitee opens: the shell's /invite page with the token. */
export const inviteLink = (origin: string, token: string) => `${origin}/invite/${encodeURIComponent(token)}`;

export const createInvite = async (fetch: Fetch, role: Role, origin: string) =>
  answer(await fetch("/api/_tansu/users/invites", write("POST", { role })), (body) => ({
    link: inviteLink(origin, body.token as string),
    role: body.role as Role,
    expiresAt: body.expiresAt as string,
  }));

export type UsersState =
  | { phase: "loading" }
  | { phase: "failed"; code: string }
  | { phase: "ready"; users: ListedUser[]; busy: boolean; code?: string; invite?: Invite };

export type UsersAction =
  | { type: "loaded"; result: Result<ListedUser[]> }
  | { type: "busy" }
  | { type: "changed"; result: Result<ListedUser> }
  | { type: "invited"; result: Result<Invite> };

export function usersReducer(state: UsersState, action: UsersAction): UsersState {
  if (action.type === "loaded")
    return action.result.ok
      ? { phase: "ready", users: action.result.value, busy: false }
      : { phase: "failed", code: action.result.code };
  if (state.phase !== "ready") return state;
  const { code: _, ...rest } = state;
  switch (action.type) {
    case "busy":
      return { ...rest, busy: true };
    case "changed": {
      if (!action.result.ok) return { ...rest, busy: false, code: action.result.code };
      const changed = action.result.value;
      return { ...rest, busy: false, users: state.users.map((user) => (user.id === changed.id ? changed : user)) };
    }
    case "invited":
      return action.result.ok
        ? { ...rest, busy: false, invite: action.result.value }
        : { ...rest, busy: false, code: action.result.code };
  }
}

/** Loads the list into `dispatch`; the returned function drops a late answer. */
export function startUsers(fetch: Fetch, dispatch: (action: UsersAction) => void): () => void {
  let live = true;
  loadUsers(fetch).then(
    (result) => live && dispatch({ type: "loaded", result }),
    () => live && dispatch({ type: "loaded", result: { ok: false, code: "offline" } }),
  );
  return () => {
    live = false;
  };
}

/** Runs one change or invite, marking the list busy until it answers; one at a time. */
export function act<T>(
  state: UsersState,
  dispatch: (action: UsersAction) => void,
  send: () => Promise<Result<T>>,
  done: (result: Result<T>) => UsersAction,
): void {
  if (state.phase !== "ready" || state.busy) return;
  dispatch({ type: "busy" });
  send().then(
    (result) => dispatch(done(result)),
    () => dispatch(done({ ok: false, code: "offline" })),
  );
}

export type UsersEvents = {
  onRole: (id: number, role: Role) => void;
  onDisabled: (id: number, disabled: boolean) => void;
  onInvite: (role: Role) => void;
};

/** What each control of the Users view does, sent through `fetch`; links are built on `origin`. */
export function usersEvents(
  state: UsersState,
  dispatch: (action: UsersAction) => void,
  fetch: Fetch,
  origin: string,
): UsersEvents {
  return {
    onRole: (id, role) =>
      act(
        state,
        dispatch,
        () => changeUser(fetch, id, { role }),
        (result) => ({ type: "changed", result }),
      ),
    onDisabled: (id, disabled) =>
      act(
        state,
        dispatch,
        () => changeUser(fetch, id, { disabled }),
        (result) => ({ type: "changed", result }),
      ),
    onInvite: (role) =>
      act(
        state,
        dispatch,
        () => createInvite(fetch, role, origin),
        (result) => ({ type: "invited", result }),
      ),
  };
}

type Target<T> = { target: T };

/** The DOM handlers the view attaches, built from its events, so they are tested without a DOM. */
export function usersHandlers(events: UsersEvents, chooseInviteRole: (role: Role) => void) {
  return {
    role: (id: number) => (event: Target<{ value: string }>) => events.onRole(id, event.target.value as Role),
    toggle: (id: number, disabled: boolean) => () => events.onDisabled(id, !disabled),
    inviteRole: (event: Target<{ value: string }>) => chooseInviteRole(event.target.value as Role),
    invite: (role: Role) => (event: { preventDefault(): void }) => {
      event.preventDefault();
      events.onInvite(role);
    },
    selectAll: (event: Target<{ select(): void }>) => event.target.select(),
  };
}
