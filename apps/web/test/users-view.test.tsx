import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { AppView } from "../src/App.tsx";
import { InviteView } from "../src/auth/AuthPages.tsx";
import { inviteToken, sessionPath } from "../src/auth/client.ts";
import { EMPTY_CATALOG } from "../src/catalog.ts";
import { createI18n } from "../src/i18n.ts";
import { UsersView } from "../src/settings/UsersSection.tsx";
import type { UsersEvents, UsersState } from "../src/settings/users.ts";

const events: UsersEvents = { onRole: () => {}, onDisabled: () => {}, onInvite: () => {} };
const ready: UsersState = {
  phase: "ready",
  busy: false,
  users: [
    { id: 1, username: "ada", role: "admin", disabled: false },
    { id: 2, username: "eve", role: "editor", disabled: true },
  ],
};

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

describe("UsersView", () => {
  it("lists users with their role and status, and no disable button for oneself", async () => {
    const html = await render(<UsersView state={ready} self={1} events={events} />);
    expect(html).toContain("ada");
    expect(html).toMatch(/aria-label="Role of eve"/);
    expect(html).toContain("Disabled");
    expect([...html.matchAll(/<button type="button"[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(["Enable"]);
    expect(html).toContain("Create invite link");
  });

  it("shows the invite link once created, and a refusal in words", async () => {
    const html = await render(
      <UsersView
        state={{
          ...ready,
          code: "last_admin",
          invite: { link: "http://x/invite/abc", role: "viewer", expiresAt: "2030-01-08T00:00:00Z" },
        }}
        self={1}
        events={events}
      />,
    );
    expect(html).toContain('value="http://x/invite/abc"');
    expect(html).toContain("Invite link with the Viewer role.");
    expect(html).toContain("The instance needs at least one enabled admin.");
  });

  it("shows loading, a failure, and Italian", async () => {
    expect(await render(<UsersView state={{ phase: "loading" }} self={1} events={events} />)).toContain("aria-busy");
    expect(
      await render(<UsersView state={{ phase: "failed", code: "forbidden" }} self={1} events={events} />),
    ).toContain("Only an admin can manage users.");
    const it = await render(<UsersView state={ready} self={1} events={events} />, "it");
    for (const text of ["Nome utente", "Disattivato", "Riattiva", "Crea link d&#x27;invito", "Lettore"])
      expect(it).toContain(text);
  });
});

describe("the invite page", () => {
  it("reads the token from /invite/<token>", () => {
    expect(inviteToken("/invite/abc")).toBe("abc");
    expect(inviteToken("/invite/a%2Fb/")).toBe("a/b");
    for (const path of ["/invite", "/invite/", "/invite/a/b", "/x/invite/a", "/invite/%E0"])
      expect(inviteToken(path)).toBeNull();
  });

  it("is reachable without a session", () => {
    expect(sessionPath({ phase: "login" }, "/invite/abc")).toBeNull();
    expect(sessionPath({ phase: "login" }, "/settings")).toBe("/login");
  });

  it("shows the join form for an invite path, and the login form otherwise", async () => {
    const props = {
      session: { phase: "login" } as const,
      search: "",
      catalog: { catalog: EMPTY_CATALOG, failed: false },
      signedIn: () => {},
      signOut: () => {},
    };
    expect(await render(<AppView {...props} pathname="/invite/abc" />)).toContain("Join Tansu");
    expect(await render(<AppView {...props} pathname="/login" />)).not.toContain("Join Tansu");
  });

  it("says why an invite failed", async () => {
    const html = await render(
      <InviteView
        state={{ values: { username: "zoe", password: "" }, busy: false, fields: {}, code: "invalid_invite" }}
        onChange={() => {}}
        onSubmit={() => {}}
      />,
      "it",
    );
    expect(html).toContain("Questo invito non è più valido.");
    expect(html).toContain("new-password");
  });
});
