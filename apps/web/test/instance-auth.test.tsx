import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { type AuthStatusState, startAuthStatus } from "../src/settings/instance-auth.ts";
import { AuthStatusView } from "../src/settings/SettingsPages.tsx";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

const status = {
  trustedHeader: { header: "remote-user", proxies: ["172.18.0.0/16", "::1/128"] },
  passkeys: { enabled: false as const, reason: "no_public_url" },
};

describe("startAuthStatus", () => {
  it("reports the status, a refusal or a network failure, and drops a late answer", async () => {
    const states: AuthStatusState[] = [];
    startAuthStatus(
      async () => new Response(JSON.stringify(status)),
      (s) => states.push(s),
    );
    startAuthStatus(
      async () => new Response("{}", { status: 403 }),
      (s) => states.push(s),
    );
    startAuthStatus(
      async () => {
        throw new TypeError("network");
      },
      (s) => states.push(s),
    );
    startAuthStatus(
      async () => new Response(JSON.stringify(status)),
      (s) => states.push(s),
    )();
    await settle();
    expect(states).toHaveLength(3);
    expect(states).toContainEqual({ phase: "ready", status });
    expect(states.filter((s) => s.phase === "failed")).toHaveLength(2);
  });
});

describe("AuthStatusView", () => {
  it("shows the trusted header with its proxies, and why passkeys are off", async () => {
    const html = await render(<AuthStatusView state={{ phase: "ready", status }} />);
    expect(html).toContain("remote-user from 172.18.0.0/16, ::1/128");
    expect(html).toContain("has not set TANSU_PUBLIC_URL");
  });

  it("shows both off or on, loading and a failure, in Italian too", async () => {
    const plain = { trustedHeader: null, passkeys: { enabled: true as const } };
    const html = await render(<AuthStatusView state={{ phase: "ready", status: plain }} />, "it");
    expect(html).toContain("Disattivato");
    expect(html).toContain("Attive");
    expect(await render(<AuthStatusView state={{ phase: "loading" }} />)).toContain('aria-busy="true"');
    expect(await render(<AuthStatusView state={{ phase: "failed" }} />)).toContain('role="alert"');
  });
});
