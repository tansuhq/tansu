import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { AppView, followLanguage, followSession, signOut, watchSignedIn } from "../src/App.tsx";
import { LoginPage, LoginView, SetupPage, SetupView } from "../src/auth/AuthPages.tsx";
import {
  amountSample,
  currencyOptions,
  type FormAction,
  type FormState,
  formHandlers,
  formReducer,
  loadSession,
  logout,
  type SetupForm,
  sendForm,
  sessionPath,
  setupDefaults,
  startSession,
  submitLogin,
  submitSetup,
} from "../src/auth/client.ts";
import { EMPTY_CATALOG } from "../src/catalog.ts";
import { createI18n } from "../src/i18n.ts";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const admin = { id: 1, username: "admin", role: "admin" as const };

/** A fetch that answers each URL from `routes`, recording the calls. */
function server(routes: Record<string, () => Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, ...(init ? { init } : {}) });
    const route = routes[url];
    if (!route) throw new TypeError("Failed to fetch");
    return route();
  };
  return { fetch, calls };
}

async function render(node: React.ReactNode) {
  const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}") });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

describe("loadSession", () => {
  it("asks for setup while no admin exists, without asking who is here", async () => {
    const { fetch, calls } = server({ "/api/_tansu/setup": () => Response.json({ needed: true }) });
    expect(await loadSession(fetch)).toEqual({ phase: "setup" });
    expect(calls.map((call) => call.url)).toEqual(["/api/_tansu/setup"]);
  });

  it("asks for a login without a session, with the instance's language", async () => {
    const { fetch } = server({
      "/api/_tansu/setup": () => Response.json({ needed: false, language: "it" }),
      "/api/_tansu/me": () => new Response(null, { status: 401 }),
    });
    expect(await loadSession(fetch)).toEqual({ phase: "login", language: "it" });
  });

  it("knows the signed-in user, and ignores a language it does not ship", async () => {
    const { fetch } = server({
      "/api/_tansu/setup": () => Response.json({ needed: false, language: "fr" }),
      "/api/_tansu/me": () => Response.json({ user: admin }),
    });
    expect(await loadSession(fetch)).toEqual({ phase: "signed-in", user: admin });
  });

  it("is offline when either request fails on the server", async () => {
    expect(await loadSession(server({ "/api/_tansu/setup": () => new Response(null, { status: 503 }) }).fetch)).toEqual(
      {
        phase: "offline",
      },
    );
    const meFails = server({
      "/api/_tansu/setup": () => Response.json({ needed: false }),
      "/api/_tansu/me": () => new Response(null, { status: 500 }),
    });
    expect(await loadSession(meFails.fetch)).toEqual({ phase: "offline" });
  });

  it("reports through startSession, a network failure as offline, nothing once cancelled", async () => {
    const seen: unknown[] = [];
    startSession(server({ "/api/_tansu/setup": () => Response.json({ needed: true }) }).fetch, (s) => seen.push(s));
    startSession(server({}).fetch, (s) => seen.push(s));
    startSession(server({ "/api/_tansu/setup": () => Response.json({ needed: true }) }).fetch, (s) => seen.push(s))();
    await settle();
    await settle();
    expect(seen).toHaveLength(2);
    expect(seen).toEqual(expect.arrayContaining([{ phase: "setup" }, { phase: "offline" }]));
  });
});

describe("sessionPath", () => {
  it("sends each session to its page and a signed-in user away from setup and login", () => {
    expect(sessionPath({ phase: "setup" }, "/p/x/y")).toBe("/setup");
    expect(sessionPath({ phase: "setup" }, "/setup")).toBeNull();
    expect(sessionPath({ phase: "login" }, "/")).toBe("/login");
    expect(sessionPath({ phase: "login" }, "/login")).toBeNull();
    expect(sessionPath({ phase: "signed-in", user: admin }, "/login")).toBe("/");
    expect(sessionPath({ phase: "signed-in", user: admin }, "/setup")).toBe("/");
    expect(sessionPath({ phase: "signed-in", user: admin }, "/settings")).toBeNull();
    expect(sessionPath({ phase: "checking" }, "/")).toBeNull();
  });
});

describe("the setup form's helpers", () => {
  it("take the browser's language, locale and time zone as defaults, and leave the currency to the admin", () => {
    expect(setupDefaults({ languages: ["it-IT", "en"], timeZone: "Europe/Rome" })).toEqual({
      code: "",
      username: "",
      password: "",
      baseCurrency: "",
      language: "it",
      numberLocale: "it-IT",
      timeZone: "Europe/Rome",
    });
    expect(setupDefaults({ languages: [], timeZone: undefined })).toMatchObject({
      language: "en",
      numberLocale: "en-US",
      timeZone: "UTC",
    });
  });

  it("list every currency with its name in the UI language", () => {
    const options = currencyOptions("en");
    expect(options.length).toBeGreaterThan(100);
    expect(options).toContainEqual({ code: "EUR", label: "EUR · Euro" });
    expect(currencyOptions("it")).toContainEqual({ code: "USD", label: "USD · dollaro statunitense" });
  });

  it("show how amounts will look, or nothing for an unusable locale or currency", () => {
    expect(amountSample("en-US", "USD")).toBe("$1,234,567.89");
    expect(amountSample("en-US", "JPY")).toBe("¥1,234,568");
    expect(amountSample("en-US", "nope")).toBeNull();
    expect(amountSample("!!", "EUR")).toBeNull();
  });
});

describe("submitting", () => {
  const form: SetupForm = {
    code: "",
    username: "admin",
    password: "fifteen characters",
    baseCurrency: "EUR",
    language: "en",
    numberLocale: "en-GB",
    timeZone: "Europe/London",
  };

  it("posts JSON and gives the user on success", async () => {
    const { fetch, calls } = server({ "/api/_tansu/setup": () => Response.json({ user: admin }) });
    expect(await submitSetup(fetch, form)).toEqual({ ok: true, user: admin });
    expect(calls[0]?.init).toMatchObject({ method: "POST", credentials: "same-origin", body: JSON.stringify(form) });
    expect(calls[0]?.init?.headers).toMatchObject({ "content-type": "application/json" });
  });

  it("gives field codes for a 422 and the error code otherwise", async () => {
    const invalid = server({
      "/api/_tansu/setup": () =>
        Response.json({ error: { code: "validation", fields: { baseCurrency: "currency" } } }, { status: 422 }),
    });
    expect(await submitSetup(invalid.fetch, form)).toEqual({ ok: false, fields: { baseCurrency: "currency" } });
    const wrong = server({
      "/api/_tansu/login": () => Response.json({ error: { code: "invalid_credentials" } }, { status: 401 }),
    });
    expect(await submitLogin(wrong.fetch, "a", "b")).toEqual({ ok: false, code: "invalid_credentials" });
    const broken = server({ "/api/_tansu/login": () => new Response("oops", { status: 500 }) });
    expect(await submitLogin(broken.fetch, "a", "b")).toEqual({ ok: false, code: "unknown" });
  });

  it("logs out with a JSON POST", async () => {
    const { fetch, calls } = server({ "/api/_tansu/logout": () => new Response(null, { status: 204 }) });
    await logout(fetch);
    expect(calls[0]).toMatchObject({ url: "/api/_tansu/logout", init: { method: "POST", body: "{}" } });
  });
});

describe("formReducer and sendForm", () => {
  type Login = { username: string; password: string };
  const start: FormState<Login> = { values: { username: "", password: "" }, busy: false, fields: {} };

  it("changes a value and clears that field's error, and only that one", () => {
    const state = formReducer(
      { ...start, fields: { username: "required", password: "password" } },
      { type: "change", name: "username", value: "ada" },
    );
    expect(state).toEqual({ values: { username: "ada", password: "" }, busy: false, fields: { password: "password" } });
  });

  it("marks a submit busy and takes the server's verdict back", () => {
    const busy = formReducer({ ...start, code: "x" }, { type: "submit" });
    expect(busy).toEqual({ ...start, busy: true });
    expect(formReducer(busy, { type: "failed", result: { ok: false, fields: { username: "required" } } })).toEqual({
      ...start,
      fields: { username: "required" },
    });
    expect(formReducer(busy, { type: "failed", result: { ok: false, code: "too_many_attempts" } })).toEqual({
      ...start,
      code: "too_many_attempts",
    });
  });

  it("sends once, then signs in or reports the failure, a network error as offline", async () => {
    const actions: FormAction<Login>[] = [];
    const users: unknown[] = [];
    sendForm(
      start,
      (a) => actions.push(a),
      async () => ({ ok: true, user: admin }),
      (u) => users.push(u),
    );
    sendForm(
      start,
      (a) => actions.push(a),
      async () => ({ ok: false, code: "invalid_credentials" }),
      () => {},
    );
    sendForm(
      start,
      (a) => actions.push(a),
      () => Promise.reject(new Error("down")),
      () => {},
    );
    sendForm(
      { ...start, busy: true },
      (a) => actions.push(a),
      async () => ({ ok: true, user: admin }),
      () => {},
    );
    await settle();
    expect(users).toEqual([admin]);
    expect(actions.filter((a) => a.type === "submit")).toHaveLength(3);
    expect(actions.filter((a) => a.type === "failed")).toEqual(
      expect.arrayContaining([
        { type: "failed", result: { ok: false, code: "invalid_credentials" } },
        { type: "failed", result: { ok: false, code: "offline" } },
      ]),
    );
  });
});

describe("the pages", () => {
  const events = { onChange: vi.fn(), onSubmit: vi.fn() };
  const setupState: FormState<SetupForm> = {
    values: setupDefaults({ languages: ["en-GB"], timeZone: "Europe/London" }),
    busy: false,
    fields: { baseCurrency: "currency", password: "password" },
  };

  it("render setup with every field, the browser defaults, a sample amount and field errors", async () => {
    const html = await render(<SetupView state={setupState} {...events} />);
    expect(html).toMatch(/<h1[^>]*>Set up Tansu<\/h1>/);
    for (const name of ["username", "password", "baseCurrency", "language", "numberLocale", "timeZone"])
      expect(html).toContain(`id="${name}"`);
    expect(html).toContain('value="Europe/London"');
    expect(html).toContain('<option value="EUR">EUR · Euro</option>');
    expect(html).toContain("Amounts will look like €1,234,567.89.");
    expect(html).toContain("Choose a currency from the list.");
    expect(html).toContain('aria-describedby="password-error"');
    expect(html).toContain("Create the administrator");
  });

  it("render the setup code only where the operator asks for it", async () => {
    expect(await render(<SetupView state={setupState} {...events} />)).not.toContain('id="code"');
    const asked = { ...setupState, fields: { code: "code" } };
    const html = await render(<SetupView state={asked} askCode {...events} />);
    expect(html.indexOf('id="code"')).toBeLessThan(html.indexOf('id="username"'));
    expect(html).toContain("This is not the setup code.");
    const { fetch } = server({ "/api/_tansu/setup": () => Response.json({ needed: true, code: true }) });
    expect(await loadSession(fetch)).toEqual({ phase: "setup", code: true });
  });

  it("render setup busy, with a request-level error", async () => {
    const html = await render(
      <SetupView state={{ ...setupState, busy: true, fields: {}, code: "setup_done" }} {...events} />,
    );
    expect(html).toContain("Creating…");
    expect(html).toContain("This instance is already set up. Reload to log in.");
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });

  it("render login, its errors, and an unknown error as a generic one", async () => {
    const login = { values: { username: "ada", password: "" }, busy: false, fields: {} };
    const html = await render(<LoginView state={login} {...events} />);
    expect(html).toMatch(/<h1[^>]*>Log in to Tansu<\/h1>/);
    expect(html).toContain('autoComplete="current-password"');
    expect(await render(<LoginView state={{ ...login, code: "too_many_attempts" }} {...events} />)).toContain(
      "Too many failed attempts.",
    );
    expect(await render(<LoginView state={{ ...login, busy: true, code: "teapot" }} {...events} />)).toContain(
      "Something went wrong. Try again.",
    );
  });

  it("wire the forms to their pages", async () => {
    expect(await render(<SetupPage signedIn={() => {}} fetch={server({}).fetch} />)).toContain("Set up Tansu");
    expect(await render(<LoginPage signedIn={() => {}} />)).toContain("Log in to Tansu");
  });
});

describe("AppView", () => {
  const base = {
    pathname: "/",
    search: "",
    catalog: { catalog: EMPTY_CATALOG, failed: false },
    signedIn: () => {},
    signOut: () => {},
  };

  it("shows each phase: checking, offline, setup, login, and the shell with the user and a logout", async () => {
    expect(await render(<AppView {...base} session={{ phase: "checking" }} />)).toContain("Loading…");
    expect(await render(<AppView {...base} session={{ phase: "offline" }} />)).toContain(
      "The server cannot be reached.",
    );
    expect(await render(<AppView {...base} session={{ phase: "setup" }} />)).toContain("Set up Tansu");
    expect(await render(<AppView {...base} session={{ phase: "login" }} fetch={server({}).fetch} />)).toContain(
      "Log in to Tansu",
    );
    const shell = await render(<AppView {...base} session={{ phase: "signed-in", user: admin }} />);
    expect(shell).toMatch(/<h1[^>]*>Home<\/h1>/);
    expect(shell).toContain(">admin</span>");
    expect(shell).toContain(">Log out</button>");
  });
});

describe("the App's effects", () => {
  it("redirect to where the session belongs, and nowhere when it fits", () => {
    const go = vi.fn();
    followSession({ phase: "login" }, "/settings", go);
    followSession({ phase: "login" }, "/login", go);
    expect(go.mock.calls).toEqual([["/login"]]);
  });

  it("switch to the instance's language only when it differs", () => {
    const i18n = { language: "en", changeLanguage: vi.fn(async () => undefined as never) };
    followLanguage(i18n, "it");
    followLanguage(i18n, "en");
    followLanguage(i18n, undefined);
    expect(i18n.changeLanguage.mock.calls).toEqual([["it"]]);
  });

  it("load the catalog only for a signed-in user", async () => {
    const seen: unknown[] = [];
    const loadNamespaces = vi.fn(async () => undefined as never);
    expect(watchSignedIn(null, server({}).fetch, { loadNamespaces }, (s) => seen.push(s))).toBeUndefined();
    const fetch = server({ "/api/_tansu/ui": () => Response.json(EMPTY_CATALOG) }).fetch;
    const cancel = watchSignedIn(1, fetch, { loadNamespaces }, (s) => seen.push(s));
    expect(cancel).toBeTypeOf("function");
    await settle();
    await settle();
    expect(seen).toEqual([{ catalog: EMPTY_CATALOG, failed: false }]);
  });

  it("sign out to the login page, keeping the language, even when the server cannot be told", async () => {
    for (const fetch of [
      server({ "/api/_tansu/logout": () => new Response(null, { status: 204 }) }).fetch,
      server({}).fetch,
    ]) {
      const catalogs: unknown[] = [];
      const sessions: unknown[] = [];
      await signOut(
        fetch,
        (c) => catalogs.push(c),
        (s) => sessions.push(s),
        "it",
      );
      expect(catalogs).toEqual([{ catalog: EMPTY_CATALOG, failed: false }]);
      expect(sessions).toEqual([{ phase: "login", language: "it" }]);
    }
    const sessions: unknown[] = [];
    await signOut(
      server({}).fetch,
      () => {},
      (s) => sessions.push(s),
      undefined,
    );
    expect(sessions).toEqual([{ phase: "login" }]);
  });
});

describe("formHandlers", () => {
  it("dispatch a change and send on submit, with the browser's default prevented", async () => {
    const actions: unknown[] = [];
    const state = { values: { username: "a", password: "b" }, busy: false, fields: {} };
    const send = vi.fn(async () => ({ ok: true as const, user: admin }));
    const signedIn = vi.fn();
    const { onChange, onSubmit } = formHandlers(state, (a) => actions.push(a), send, signedIn);
    onChange("username", "ada");
    const preventDefault = vi.fn();
    onSubmit({ preventDefault });
    await settle();
    expect(preventDefault).toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith({ username: "a", password: "b" });
    expect(signedIn).toHaveBeenCalledWith(admin);
    expect(actions).toEqual([{ type: "change", name: "username", value: "ada" }, { type: "submit" }]);
  });
});
