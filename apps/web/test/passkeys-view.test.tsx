import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { LoginView } from "../src/auth/AuthPages.tsx";
import type { PasskeysEvents, PasskeysState } from "../src/auth/passkeys.ts";
import { createI18n } from "../src/i18n.ts";
import { AccountSection, PasskeysView } from "../src/settings/AccountSection.tsx";

const events: PasskeysEvents = { onName: () => {}, onAdd: () => {}, onRename: () => {}, onRemove: () => {} };
const laptop = { id: "a", name: "Laptop", createdAt: "2030-01-05T10:00:00.000Z", lastUsedAt: null };
const phone = { id: "b", name: "Phone", createdAt: "2030-01-06T10:00:00.000Z", lastUsedAt: "2030-02-01T10:00:00.000Z" };
const ready: PasskeysState = { phase: "ready", passkeys: [laptop, phone], busy: false, name: "" };

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

describe("PasskeysView", () => {
  it("lists passkeys with when they were added and last used, each renamable and removable", async () => {
    const html = await render(<PasskeysView state={ready} events={events} />);
    expect(html).toContain('aria-label="Name of passkey Laptop"');
    expect(html).toContain('value="Phone"');
    expect(html).toContain("Added Jan 5, 2030");
    expect(html).toContain("last used Feb 1, 2030");
    expect([...html.matchAll(/>(Rename|Remove)</g)].map((m) => m[1])).toEqual(["Rename", "Remove", "Rename", "Remove"]);
    expect(html).toContain("Add a passkey");
  });

  it("says when there are none, when it waits for the device, and why one failed", async () => {
    expect(await render(<PasskeysView state={{ ...ready, passkeys: [] }} events={events} />)).toContain(
      "No passkeys yet.",
    );
    const busy = await render(<PasskeysView state={{ ...ready, busy: true, code: "cancelled" }} events={events} />);
    expect(busy).toContain("Waiting for the device…");
    expect(busy).toMatch(/<button type="submit" disabled=""/);
    expect(busy).toContain("the request was cancelled or timed out");
    expect(await render(<PasskeysView state={{ ...ready, code: "teapot" }} events={events} />)).toContain(
      "Something went wrong. Try again.",
    );
  });

  it("says why passkeys are off, and a load that failed", async () => {
    for (const [reason, text] of [
      ["no_public_url", "has not set TANSU_PUBLIC_URL"],
      ["insecure_origin", "must be an https address"],
      ["unsupported_browser", "does not support passkeys"],
      ["offline", "cannot be reached"],
    ] as const)
      expect(await render(<PasskeysView state={{ phase: "off", reason }} events={events} />)).toContain(text);
    const failed = await render(<PasskeysView state={{ phase: "failed", code: "offline" }} events={events} />);
    expect(failed).toContain('role="alert"');
    expect(await render(<PasskeysView state={{ phase: "loading" }} events={events} />)).toContain('aria-busy="true"');
  });

  it("speaks Italian", async () => {
    const html = await render(<AccountSection username="ada" />, "it");
    expect(html).toContain("Accesso effettuato come ada.");
    expect(await render(<PasskeysView state={ready} events={events} />, "it")).toContain("Aggiungi una passkey");
  });
});

describe("LoginView's passkey button", () => {
  const login = { values: { username: "", password: "" }, busy: false, fields: {} };
  const onClick = () => {};
  const base = { state: login, onChange: () => {}, onSubmit: () => {} };

  it("is hidden while passkeys are off", async () => {
    const html = await render(<LoginView {...base} passkey={{ state: { phase: "hidden" }, onClick }} />);
    expect(html).not.toContain("passkey");
  });

  it("offers a passkey, waits for it, and says why it failed", async () => {
    const html = await render(<LoginView {...base} passkey={{ state: { phase: "ready", busy: false }, onClick }} />);
    expect(html).toContain("Sign in with a passkey");
    const busy = await render(
      <LoginView {...base} passkey={{ state: { phase: "ready", busy: true, code: "invalid_credentials" }, onClick }} />,
    );
    expect(busy).toContain("Waiting for the passkey…");
    expect(busy).toContain("This passkey cannot sign in here.");
    expect(
      await render(<LoginView {...base} passkey={{ state: { phase: "ready", busy: false, code: "x" }, onClick }} />),
    ).toContain("Something went wrong. Try again.");
  });
});
