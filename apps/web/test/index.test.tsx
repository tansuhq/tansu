import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { App, packageName } from "../src/index.ts";

describe("web", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("web");
  });

  it("renders the shell at Home before the catalog arrives", async () => {
    const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <App fetch={async () => new Response(null, { status: 401 })} />
      </I18nextProvider>,
    );
    expect(html).toContain("Tansu");
    expect(html).toMatch(/<h1[^>]*>Home<\/h1>/);
    expect(html).toContain('href="/settings"');
  });
});
