import type { ConfigSchema } from "@tansuhq/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import type { SettingsState } from "../src/settings/client.ts";
import { toForm } from "../src/settings/form.ts";
import { PluginSettingsView, SettingsPage } from "../src/settings/SettingsPages.tsx";

const schema: ConfigSchema = {
  type: "object",
  required: ["target"],
  properties: {
    target: { type: "integer", "x-tansu-widget": "money", "x-tansu-label": "goals:settings.target" },
    rate: { type: "number", "x-tansu-widget": "percent" },
    note: { type: "string", "x-tansu-widget": "textarea", "x-tansu-help": "goals:settings.noteHelp" },
    secret: { type: "string", "x-tansu-widget": "password" },
    mode: { type: "string", enum: ["fast", "slow"] },
    count: { type: "integer" },
    start: { type: "string", format: "month" },
    day: { type: "string", format: "date" },
    site: { type: "string", format: "uri" },
    name: { type: "string" },
    on: { type: "boolean" },
    tags: { type: "array", items: { type: "string" } },
    link: { type: "object", description: "Where it points", properties: { label: { type: "string" } } },
  },
};

async function render(state: SettingsState) {
  const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
  i18n.addResourceBundle("en", "goals", { name: "Savings goals", settings: { target: "Target", noteHelp: "A note." } });
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <PluginSettingsView title="goals:name" state={state} dispatch={() => {}} />
    </I18nextProvider>,
  );
}

const editing = (overrides: Partial<SettingsState & { phase: "editing" }> = {}): SettingsState => ({
  phase: "editing",
  schema,
  values: toForm(schema, { target: 1250, mode: "slow", on: true, tags: ["a", "b"] }, 2),
  errors: {},
  ...overrides,
});

describe("PluginSettingsView", () => {
  it("renders an input for each widget, prefilled", async () => {
    const html = await render(editing());
    expect(html).toMatch(/<h1[^>]*>Savings goals<\/h1>/);
    expect(html).toMatch(/<label for="target"[^>]*>Target \*<\/label>/);
    expect(html).toMatch(/<input id="target"[^>]*inputMode="decimal"[^>]*value="12.5"/);
    expect(html).toMatch(/<label for="rate"[^>]*>rate \(%\)<\/label>/);
    expect(html).toMatch(/<textarea id="note"/);
    expect(html).toContain("A note.");
    expect(html).toMatch(/<input id="secret"[^>]*type="password"/);
    expect(html).toMatch(/<select id="mode"[^>]*>.*<option value="slow" selected="">slow<\/option>/);
    expect(html).toMatch(/<input id="start"[^>]*type="month"/);
    expect(html).toMatch(/<input id="day"[^>]*type="date"/);
    expect(html).toMatch(/<input id="site"[^>]*type="url"/);
    expect(html).toMatch(/<input id="name"[^>]*type="text"[^>]*value=""/);
    expect(html).toMatch(/<input id="on"[^>]*type="checkbox"[^>]*checked=""/);
    expect(html).toMatch(/<textarea id="tags"[^>]*>a\nb<\/textarea>/);
    expect(html).toContain("One per line.");
    expect(html).toMatch(/<fieldset[^>]*><legend[^>]*>link<\/legend><p[^>]*>Where it points<\/p>/);
    expect(html).toMatch(/<input id="link.label"/);
    expect(html).toMatch(/<button type="submit"[^>]*class="[^"]*hover:[^"]*active:[^"]*"[^>]*>Save<\/button>/);
    expect(html).toMatch(/text-base/);
  });

  it("shows field errors in the user's language and a save failure", async () => {
    const html = await render(
      editing({ errors: { target: "validation.required", "link.label": "validation.tooLong" }, message: "down" }),
    );
    expect(html).toContain("Required.");
    expect(html).toContain("Too long.");
    expect(html).toMatch(/<p role="alert"[^>]*>down<\/p>/);
  });

  it("shows loading, a refusal, saving and saved", async () => {
    expect(await render({ phase: "loading" })).toContain('aria-busy="true"');
    expect(await render({ phase: "failed", message: "f: bad" })).toMatch(/<p role="alert"[^>]*>f: bad<\/p>/);
    const saving = await render({ ...(editing() as SettingsState & { phase: "editing" }), phase: "saving" });
    expect(saving).toMatch(/<button type="submit" disabled=""[^>]*>Saving…<\/button>/);
    expect(await render({ ...(editing() as SettingsState & { phase: "editing" }), phase: "saved" })).toContain(
      "Saved.",
    );
  });
});

describe("SettingsPage", () => {
  it("says so when there is nothing to set", async () => {
    const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <SettingsPage settings={[]} />
      </I18nextProvider>,
    );
    expect(html).toContain("Nothing to set yet.");
  });
});
