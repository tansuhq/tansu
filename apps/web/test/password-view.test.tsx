import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { submitPassword } from "../src/auth/client.ts";
import { createI18n } from "../src/i18n.ts";
import { PasswordSection, PasswordView } from "../src/settings/PasswordSection.tsx";

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

const values = { current: "", password: "" };
const view = (state: Partial<Parameters<typeof PasswordView>[0]["state"]>, language: "en" | "it" = "en") =>
  render(
    <PasswordView
      username="ada"
      state={{ values, busy: false, fields: {}, ...state }}
      onChange={() => {}}
      onSubmit={() => {}}
    />,
    language,
  );

describe("PasswordView", () => {
  it("asks for the current and the new password, in words a password manager knows", async () => {
    const html = await render(<PasswordSection username="ada" changed={() => {}} />);
    for (const word of ["username", "current-password", "new-password"])
      expect(html).toContain(`autoComplete="${word}"`);
    expect(html).toContain("At least 15 characters.");
    expect(html).not.toContain("Password changed.");
  });

  it("says beside each field what is wrong with it, and below what is wrong with the request", async () => {
    const html = await view({ fields: { current: "current", password: "password" } });
    expect(html).toContain('aria-describedby="account-current-error"');
    expect(html).toContain("This is not your current password.");
    expect(html).toContain("A password has 15 to 1,024 characters.");
    expect(await view({ code: "too_many_attempts" })).toContain("Too many failed attempts.");
    expect(await view({ code: "teapot" }, "it")).toContain("Qualcosa è andato storto.");
    expect(await view({ busy: true })).toContain("Changing…");
  });
});

describe("submitPassword", () => {
  it("sends both and reads the answer", async () => {
    const user = { id: 1, username: "ada", role: "admin" };
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ user }));
    expect(await submitPassword(fetch, "old", "new")).toEqual({ ok: true, user });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/_tansu/password");
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({ current: "old", password: "new" });
  });
});
