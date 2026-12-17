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
  secrets: {},
  review: {},
  errors: {},
  ...overrides,
});

describe("PluginSettingsView after an upgrade", () => {
  it("says which stored settings no longer fit, names removed ones, and shows each reason in place", async () => {
    const review = { count: "validation.type", old: "validation.unknown" };
    const html = await render(editing({ review, errors: { count: "validation.type" } }));
    expect(html).toContain("no longer accepts some stored settings");
    expect(html).toContain("removed at the next save: old");
    expect(html).toContain("Not the right kind of value.");
    expect(await render(editing())).not.toContain("no longer accepts");
  });
});

describe("PluginSettingsView with a secret", () => {
  const secretSchema: ConfigSchema = {
    type: "object",
    required: ["apiKey"],
    properties: { apiKey: { type: "string", "x-tansu-secret": true } },
  };
  const state = (set: boolean): SettingsState => ({
    phase: "editing",
    schema: secretSchema,
    values: { apiKey: "" },
    secrets: { apiKey: set },
    review: {},
    errors: {},
  });

  it("says a stored secret is kept when left empty, and offers to remove it", async () => {
    const html = await render(state(true));
    const input = html.match(/<input[^>]*name="apiKey"[^>]*>/)?.[0] ?? "";
    expect(input).toContain('type="password"');
    expect(input).toContain('autoComplete="new-password"');
    expect(input).toContain('placeholder="Saved. Leave empty to keep it."');
    expect(input).not.toContain("required");
    expect(html).toContain('name="apiKey:clear"');
    expect(html).toContain("Remove the saved value");
  });

  it("asks for a value when none is stored", async () => {
    const html = await render(state(false));
    const input = html.match(/<input[^>]*name="apiKey"[^>]*>/)?.[0] ?? "";
    expect(input).toContain('placeholder="Not set"');
    expect(input).toContain('required=""');
    expect(html).not.toContain("apiKey:clear");
  });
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

const instance = { baseCurrency: "EUR", currencyExponent: 2, numberLocale: "it-IT", timeZone: "Europe/Rome" };

async function page(props: Partial<Parameters<typeof SettingsPage>[0]> = {}, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  i18n.addResourceBundle(language, "goals", { name: "Savings goals" });
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <SettingsPage userRole="viewer" settings={[]} instance={instance} {...props} />
    </I18nextProvider>,
  );
}

const sectionLinks = (html: string) =>
  [...html.matchAll(/<a [^>]*href="(\/settings\/[a-z]+)"/g)].map((match) => match[1]);

describe("SettingsPage", () => {
  it("flags in Settings → Plugins a plugin whose stored settings need a look", async () => {
    const html = await page({
      userRole: "editor",
      section: "plugins",
      settings: [
        { plugin: "goals", title: "goals:name", review: true },
        { plugin: "notes", title: "notes:name" },
      ],
    });
    expect(html.match(/Check after the update/g)).toHaveLength(1);
  });

  it("opens Appearance first for a viewer, and Account with who is signed in and the passkeys loading", async () => {
    const first = await page({ username: "vic" });
    expect(sectionLinks(first)).toEqual(["/settings/appearance", "/settings/account", "/settings/sidebar"]);
    expect(first).toMatch(/<h2[^>]*>Appearance<\/h2>/);
    expect(first).toContain("Tansu (built in)");
    const html = await page({ username: "vic", section: "account" });
    expect(html).toMatch(/<h2[^>]*>Account<\/h2>/);
    expect(html).toContain("Signed in as vic.");
    expect(html).toMatch(/<h3[^>]*>Passkeys<\/h3>/);
    expect(html).toContain('aria-busy="true"');
  });

  it("shows an admin the seven sections and opens Instance first, read-only", async () => {
    const html = await page({ userRole: "admin" });
    expect(sectionLinks(html)).toEqual([
      "/settings/instance",
      "/settings/users",
      "/settings/plugins",
      "/settings/appearance",
      "/settings/backups",
      "/settings/account",
      "/settings/sidebar",
    ]);
    expect(html).toMatch(/<a href="\/settings\/instance" aria-current="page"/);
    expect(html).toMatch(/<h2[^>]*>Instance<\/h2>/);
    for (const value of ["EUR", "it-IT", "Europe/Rome", "English", "Chosen at setup."]) expect(html).toContain(value);
  });

  it("opens the asked section, with a placeholder for those later slices fill", async () => {
    expect(await page({ userRole: "admin", section: "users" })).toContain('aria-busy="true"');
    const backups = await page({ userRole: "admin", section: "backups" });
    expect(backups).toMatch(/<a href="\/settings\/backups" aria-current="page"/);
    expect(backups).toContain('aria-busy="true"');
    expect(backups).not.toContain("Coming in a later version.");
    const plugins = await page({ userRole: "admin", section: "plugins" });
    expect(plugins).toContain("No plugin has settings you can change.");
  });

  it("gives an editor Plugins, Appearance and Account, and refuses the admin's sections", async () => {
    const settings = [{ plugin: "goals", title: "goals:name" }];
    const html = await page({ userRole: "editor", settings });
    expect(sectionLinks(html)).toEqual([
      "/settings/plugins",
      "/settings/appearance",
      "/settings/account",
      "/settings/sidebar",
    ]);
    expect(html).toMatch(/<a href="\/settings\/plugins\/goals"[^>]*>Savings goals<\/a>/);
    const refused = await page({ userRole: "editor", settings, section: "backups" });
    expect(refused).toContain('role="alert"');
    expect(refused).toContain("Your role cannot open this section.");
    expect(refused).not.toContain("Coming in a later version.");
  });

  it("speaks Italian", async () => {
    const html = await page({ userRole: "admin" }, "it");
    for (const text of ["Impostazioni", "Istanza", "Utenti", "Aspetto", "Backup", "Fuso orario", "italiano"])
      expect(html).toContain(text);
  });
});
