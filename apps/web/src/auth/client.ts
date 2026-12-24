import { detectLanguage, LANGUAGES, type Language } from "../i18n.ts";

// Who is using the shell (M1-11): nobody yet (setup), someone who must log
// in, or a signed-in user. The state comes from GET /api/_tansu/setup and
// /me; the forms post to /setup and /login. Pages only wire events: the
// logic lives here, where tests reach it without a DOM.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type SessionUser = { id: number; username: string; role: "admin" | "editor" | "viewer" };

export type Session =
  | { phase: "checking" }
  | { phase: "offline" }
  /** `code`: the operator asks for TANSU_SETUP_CODE. */
  | { phase: "setup"; code?: true }
  | { phase: "login"; language?: Language }
  | { phase: "signed-in"; user: SessionUser; language?: Language };

const JSON_HEADERS = { "content-type": "application/json", accept: "application/json" };
const read = { credentials: "same-origin" as const, headers: { accept: "application/json" } };

const languageOf = (value: unknown): Language | undefined =>
  (LANGUAGES as readonly unknown[]).includes(value) ? (value as Language) : undefined;

export async function loadSession(fetch: Fetch): Promise<Session> {
  const status = await fetch("/api/_tansu/setup", read);
  if (!status.ok) return { phase: "offline" };
  const setup = (await status.json()) as { needed?: boolean; code?: unknown; language?: unknown };
  if (setup.needed) return { phase: "setup", ...(setup.code === true ? { code: true } : {}) };
  const language = languageOf(setup.language);
  const me = await fetch("/api/_tansu/me", read);
  if (me.status === 401) return { phase: "login", ...(language ? { language } : {}) };
  if (!me.ok) return { phase: "offline" };
  const { user } = (await me.json()) as { user: SessionUser };
  return { phase: "signed-in", user, ...(language ? { language } : {}) };
}

/** Loads the session into `report`, an unreachable server as offline; the returned function drops a late report. */
export function startSession(fetch: Fetch, report: (session: Session) => void): () => void {
  let live = true;
  loadSession(fetch).then(
    (session) => live && report(session),
    () => live && report({ phase: "offline" }),
  );
  return () => {
    live = false;
  };
}

/** Where the address bar should be for this session, or null where it already fits. */
export function sessionPath(session: Session, pathname: string): string | null {
  if (session.phase === "setup") return pathname === "/setup" ? null : "/setup";
  // An invite link works without a session: it makes one.
  if (session.phase === "login") return pathname === "/login" || inviteToken(pathname) ? null : "/login";
  if (session.phase === "signed-in" && (pathname === "/setup" || pathname === "/login")) return "/";
  return null;
}

export type SetupForm = {
  code: string;
  username: string;
  password: string;
  baseCurrency: string;
  language: string;
  numberLocale: string;
  timeZone: string;
};

/** The browser's language, number locale and time zone as the defaults; the currency is the admin's choice. */
export function setupDefaults(browser: { languages: readonly string[]; timeZone: string | undefined }): SetupForm {
  return {
    code: "",
    username: "",
    password: "",
    baseCurrency: "",
    language: detectLanguage(browser.languages),
    numberLocale: browser.languages[0] ?? "en-US",
    timeZone: browser.timeZone ?? "UTC",
  };
}

/** Every ISO 4217 currency Intl knows, labelled in `language`: "EUR · Euro". */
export function currencyOptions(language: string): { code: string; label: string }[] {
  const names = new Intl.DisplayNames([language], { type: "currency" });
  return Intl.supportedValuesOf("currency").map((code) => ({ code, label: `${code} · ${names.of(code) ?? code}` }));
}

/** A sample of how amounts will look with this locale and currency, or null while either is unusable. */
export function amountSample(numberLocale: string, currency: string): string | null {
  try {
    return new Intl.NumberFormat(numberLocale, { style: "currency", currency }).format(1234567.891);
  } catch {
    return null;
  }
}

export type Submitted =
  | { ok: true; user: SessionUser }
  | { ok: false; fields: Record<string, string> }
  | { ok: false; code: string; ticket?: string };

async function submit(fetch: Fetch, url: string, body: unknown): Promise<Submitted> {
  const response = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
  const parsed = (await response.json().catch(() => ({}))) as {
    user?: SessionUser;
    secondFactor?: string;
    ticket?: string;
    error?: { code?: string; fields?: Record<string, string> };
  };
  if (response.ok && parsed.user) return { ok: true, user: parsed.user };
  // The password was right and TOTP is on: the code step comes next.
  if (response.ok && parsed.secondFactor === "totp" && typeof parsed.ticket === "string")
    return { ok: false, code: "second_factor", ticket: parsed.ticket };
  if (response.status === 422 && parsed.error?.fields) return { ok: false, fields: parsed.error.fields };
  return { ok: false, code: parsed.error?.code ?? "unknown" };
}

export const submitSetup = (fetch: Fetch, form: SetupForm) => submit(fetch, "/api/_tansu/setup", form);

/** The token in an `/invite/<token>` path, or null. */
export function inviteToken(pathname: string): string | null {
  const match = /^\/invite\/([^/]+)\/?$/.exec(pathname);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export const submitInvite = (fetch: Fetch, token: string, username: string, password: string) =>
  submit(fetch, "/api/_tansu/invites/accept", { token, username, password });

/** Changes the signed-in user's password; the answer carries a new session. */
export const submitPassword = (fetch: Fetch, current: string, password: string) =>
  submit(fetch, "/api/_tansu/password", { current, password });

export const submitLogin = (fetch: Fetch, username: string, password: string) =>
  submit(fetch, "/api/_tansu/login", { username, password });

/** The login's code step, after a password with TOTP on: a code from the app or a recovery code. */
export const submitTotpStep = (fetch: Fetch, ticket: string, code: string) =>
  submit(fetch, "/api/_tansu/login/totp", { ticket, code });

/** Hands a second-factor ticket to `keep`, and the result on unchanged. */
export function passTicket(result: Submitted, keep: (ticket: string) => void): Submitted {
  if (!result.ok && "ticket" in result && result.ticket) keep(result.ticket);
  return result;
}

/** An expired or spent ticket sends the user back to the password step. */
export function expiredTicket(result: Submitted, back: () => void): Submitted {
  if (!result.ok && "code" in result && result.code === "invalid_ticket") back();
  return result;
}

export async function logout(fetch: Fetch): Promise<void> {
  await fetch("/api/_tansu/logout", { method: "POST", credentials: "same-origin", headers: JSON_HEADERS, body: "{}" });
}

/** A form's state: its values, the server's verdict and whether a request is out. */
export type FormState<T> = { values: T; busy: boolean; fields: Record<string, string>; code?: string };

export type FormAction<T> =
  | { type: "change"; name: keyof T; value: string }
  | { type: "submit" }
  | { type: "failed"; result: Exclude<Submitted, { ok: true }> };

export function formReducer<T>(state: FormState<T>, action: FormAction<T>): FormState<T> {
  switch (action.type) {
    case "change": {
      const { [action.name as string]: _, ...fields } = state.fields;
      return { ...state, values: { ...state.values, [action.name]: action.value }, fields };
    }
    case "submit":
      return { values: state.values, busy: true, fields: {} };
    case "failed":
      return "fields" in action.result
        ? { values: state.values, busy: false, fields: action.result.fields }
        : { values: state.values, busy: false, fields: {}, code: action.result.code };
  }
}

/**
 * Sends the form once (a second submit while one is out does nothing),
 * then reports the user on success or hands the failure to the form.
 */
export function sendForm<T>(
  state: FormState<T>,
  dispatch: (action: FormAction<T>) => void,
  send: (values: T) => Promise<Submitted>,
  signedIn: (user: SessionUser) => void,
): void {
  if (state.busy) return;
  dispatch({ type: "submit" });
  send(state.values).then(
    (result) => (result.ok ? signedIn(result.user) : dispatch({ type: "failed", result })),
    () => dispatch({ type: "failed", result: { ok: false, code: "offline" } }),
  );
}

/** A form's events: a change updates one field; a submit, its default prevented, sends the form. */
export function formHandlers<T>(
  state: FormState<T>,
  dispatch: (action: FormAction<T>) => void,
  send: (values: T) => Promise<Submitted>,
  signedIn: (user: SessionUser) => void,
): { onChange: (name: keyof T, value: string) => void; onSubmit: (event: { preventDefault(): void }) => void } {
  return {
    onChange: (name, value) => dispatch({ type: "change", name, value }),
    onSubmit: (event) => {
      event.preventDefault();
      sendForm(state, dispatch, send, signedIn);
    },
  };
}
