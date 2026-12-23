import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import {
  type ApiToken,
  startTokens,
  type TokensAction,
  type TokensState,
  tokensHandlers,
  tokensReducer,
} from "../src/auth/api-tokens.ts";
import { createI18n } from "../src/i18n.ts";
import { TokensSection, TokensView } from "../src/settings/TokensSection.tsx";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const laptop: ApiToken = {
  id: 1,
  name: "Laptop",
  createdAt: "2030-01-01T00:00:00.000Z",
  expiresAt: "2030-04-01T12:00:00.000Z",
  lastUsedAt: null,
};
const secret = `tansu_${"A".repeat(43)}`;
const down = async () => {
  throw new TypeError("network");
};

/** A fake server and the block's state behind it: each route answers `[status, body]`. */
function page(routes: Record<string, [number, unknown]>, fetch = server(routes)) {
  let state: TokensState = { phase: "loading" };
  const dispatch = (action: TokensAction) => {
    state = tokensReducer(state, action);
  };
  return {
    start: () => startTokens(fetch, dispatch),
    on: () => tokensHandlers(state, dispatch, fetch),
    state: () => state,
    calls: (fetch as ReturnType<typeof server>).calls,
  };
}
function server(routes: Record<string, [number, unknown]>) {
  const calls: { route: string; body: unknown }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const route = `${init?.method ?? "GET"} ${url.replace("/api/_tansu", "")}`;
    calls.push({ route, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const [status, body] = routes[route] ?? [404, { error: { code: "not_found" } }];
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  };
  return Object.assign(fetch, { calls });
}
const submit = { preventDefault: () => {} };
const value = (text: string) => ({ target: { value: text } });

describe("the tokens block", () => {
  it("loads, makes a token that is shown until it is copied, and revokes one", async () => {
    const { token: _, ...phone } = { ...laptop, id: 2, name: "Phone", expiresAt: null, token: secret };
    const { start, on, state, calls } = page({
      "GET /tokens": [200, { tokens: [laptop] }],
      "POST /tokens": [201, { ...phone, token: secret }],
      "DELETE /tokens/1": [204, null],
    });
    start();
    await settle();
    expect(state()).toEqual({ phase: "ready", tokens: [laptop], name: "", days: 90, busy: false });
    on().name(value(" Phone "));
    on().days(value("null"));
    on().days(value("12"));
    on().create(submit);
    expect(state()).toMatchObject({ busy: true });
    on().create(submit);
    await settle();
    expect(calls.slice(1)).toEqual([{ route: "POST /tokens", body: { name: "Phone", days: null } }]);
    expect(state()).toMatchObject({ tokens: [laptop, phone], name: "", fresh: { name: "Phone", token: secret } });
    on().copied();
    expect(JSON.stringify(state())).not.toContain(secret);
    on().revoke(1)();
    await settle();
    expect(state()).toMatchObject({ busy: false, tokens: [phone] });
  });

  it("says why something was refused", async () => {
    const { start, on, state } = page({
      "GET /tokens": [200, { tokens: [laptop] }],
      "POST /tokens": [409, { error: { code: "too_many_tokens" } }],
    });
    on().create(submit);
    start();
    await settle();
    on().create(submit);
    expect(state()).toMatchObject({ code: "invalid_name" });
    on().name(value("x"));
    on().create(submit);
    await settle();
    expect(state()).toMatchObject({ code: "too_many_tokens", name: "x", busy: false });
    on().revoke(1)();
    await settle();
    expect(state()).toMatchObject({ code: "not_found", tokens: [laptop] });
  });

  it("says when the server is away, and drops an answer that comes too late", async () => {
    const away = page({}, down as never);
    away.start();
    await settle();
    expect(away.state()).toEqual({ phase: "failed", code: "offline" });
    const late = page({ "GET /tokens": [200, { tokens: [] }] });
    late.start()();
    await settle();
    expect(late.state()).toEqual({ phase: "loading" });
    const ready = tokensReducer({ phase: "loading" }, { type: "loaded", result: { ok: true, value: [laptop] } });
    const seen: TokensAction[] = [];
    tokensHandlers(ready, (action) => seen.push(action), down).revoke(1)();
    await settle();
    expect(seen.at(-1)).toEqual({ type: "revoked", result: { ok: false, code: "offline" } });
  });
});

describe("TokensView", () => {
  const now = new Date("2030-02-01T00:00:00.000Z");
  const ready: TokensState = { phase: "ready", tokens: [], name: "", days: 90, busy: false };
  async function view(state: TokensState, language: "en" | "it" = "en") {
    const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
    const on = tokensHandlers(state, () => {}, down);
    return renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <TokensView state={state} on={on} now={now} />
      </I18nextProvider>,
    );
  }

  it("lists the tokens with their use and their end", async () => {
    const used = { ...laptop, id: 2, name: "Phone", lastUsedAt: "2030-01-15T00:00:00.000Z", expiresAt: null };
    const old = { ...laptop, id: 3, name: "Old", expiresAt: "2030-01-31T00:00:00.000Z" };
    const html = await view({ ...ready, tokens: [laptop, used, old] });
    expect(html).toContain("never used · expires Apr 1, 2030");
    expect(html).toMatch(/last used Jan 1[45], 2030 · no end date/);
    expect(html).toMatch(/expired Jan 3[01], 2030/);
    expect(html).toContain('aria-label="Revoke token Old"');
  });

  it("shows the new token once, the form with 90 days chosen, and a refusal", async () => {
    const html = await view({ ...ready, fresh: { name: "Phone", token: secret }, code: "too_many_tokens" });
    expect(html).toContain(secret);
    expect(html).toContain("shown only this time");
    expect(html).toContain("No tokens yet.");
    expect(html).toContain('<option value="90" selected="">90 days</option>');
    expect(html).toContain("at most 20 tokens");
    expect(await view({ ...ready, busy: true }, "it")).toContain("Finché non lo revoco");
  });

  it("shows loading and a failed load", async () => {
    expect(renderToStaticMarkup(<TokensSection />)).toContain('aria-busy="true"');
    expect(await view({ phase: "failed", code: "offline" })).toContain("cannot be reached");
  });
});
