import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { LoginPage, TotpStepView } from "../src/auth/AuthPages.tsx";
import type { TotpEvents, TotpState } from "../src/auth/totp.ts";
import { createI18n } from "../src/i18n.ts";
import { QrCode, TotpSection, TotpView } from "../src/settings/TotpSection.tsx";

const events: TotpEvents = {
  onStart: () => {},
  onInput: () => {},
  onConfirm: () => {},
  onDisable: () => {},
  onCancel: () => {},
  onDone: () => {},
};
const enrolment = { secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://totp/Tansu:ada?secret=JBSWY3DPEHPK3PXP" };

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

const view = (state: TotpState, language: "en" | "it" = "en") =>
  render(<TotpView state={state} events={events} />, language);

describe("TotpView", () => {
  it("offers to turn it on, and says why that failed", async () => {
    const html = await view({ phase: "off", busy: false, code: "offline" });
    expect(html).toContain("your password alone signs you in");
    expect(html).toContain(">Turn on<");
    expect(html).toContain("cannot be reached");
  });

  it("shows the QR code, the key by hand and the code field while enrolling", async () => {
    const html = await view({ phase: "enrolling", enrolment, input: "12", busy: false, code: "invalid_code" });
    expect(html).toContain('aria-label="QR code for your authenticator app"');
    expect(html).toContain("<rect");
    expect(html).toContain("JBSWY3DPEHPK3PXP");
    expect(html).toContain('autoComplete="one-time-code"');
    expect(html).toContain("That code is not valid.");
  });

  it("shows the recovery codes once, then how many are left", async () => {
    const codes = await view({ phase: "codes", recoveryCodes: ["AAAAA-BBBBB", "CCCCC-DDDDD"] });
    expect(codes).toContain("AAAAA-BBBBB");
    expect(codes).toContain("They are shown only now.");
    expect(await view({ phase: "on", recoveryCodesLeft: 1, input: "", busy: false })).toContain(
      "1 recovery code left.",
    );
    const on = await view({ phase: "on", recoveryCodesLeft: 7, input: "", busy: true, code: "too_many_attempts" });
    expect(on).toContain("7 recovery codes left.");
    expect(on).toContain("Too many wrong codes.");
    expect(await view({ phase: "on", recoveryCodesLeft: 7, input: "", busy: false }, "it")).toContain(
      "Restano 7 codici di recupero.",
    );
  });

  it("shows loading and a failed load", async () => {
    expect(await view({ phase: "loading" })).toContain('aria-busy="true"');
    expect(await view({ phase: "failed", code: "teapot" })).toContain("Something went wrong. Try again.");
    expect(await render(<TotpSection />)).toContain('aria-busy="true"');
  });

  it("draws a QR code with tokens only", async () => {
    const html = await render(<QrCode text="otpauth://totp/x" label="QR" />);
    expect(html).toContain('fill="currentColor"');
    expect(html).not.toMatch(/#[0-9a-f]{3,6}/i);
  });
});

describe("the login's code step", () => {
  const state = { values: { code: "" }, busy: false, fields: {} };
  it("asks for a code or a recovery code, says why it failed, and leads back", async () => {
    const html = await render(
      <TotpStepView
        state={{ ...state, code: "invalid_code" }}
        onChange={() => {}}
        onSubmit={() => {}}
        onBack={() => {}}
      />,
    );
    expect(html).toContain("Enter your code");
    expect(html).toContain("or one of your recovery codes");
    expect(html).toContain("That code is not valid.");
    expect(html).toContain("Back to the password");
    expect(
      await render(
        <TotpStepView state={{ ...state, busy: true }} onChange={() => {}} onSubmit={() => {}} onBack={() => {}} />,
        "it",
      ),
    ).toContain("Inserisci il codice");
  });

  it("starts at the password step", async () => {
    expect(await render(<LoginPage signedIn={() => {}} />)).toContain("Log in to Tansu");
  });
});
