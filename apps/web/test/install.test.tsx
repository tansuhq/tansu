import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { InstallDialogView } from "../src/settings/InstallDialog.tsx";
import {
  awaitRestart,
  type Check,
  closable,
  type InstallAction,
  type InstallState,
  installReducer,
  installStep,
  type LoadedPlugin,
} from "../src/settings/install.ts";
import {
  followInstall,
  InstallByName,
  openByName,
  openRow,
  PluginCatalog,
  PluginCatalogView,
  rowAction,
  submitByName,
} from "../src/settings/PluginCatalog.tsx";

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

const check: Check = {
  package: "tansu-plugin-good",
  version: "1.2.0",
  installed: null,
  installable: true,
  reason: null,
  plugin: {
    pluginId: "good",
    kind: "analysis",
    engines: ">=0.0.0",
    enginesSatisfied: true,
    provides: ["x@1"],
    requires: [
      { contract: "greeting@1", satisfied: true },
      { contract: "other@1", satisfied: false },
    ],
  },
};

const row = (extra: Partial<LoadedPlugin> = {}): LoadedPlugin => ({
  package: "tansu-plugin-good",
  pluginId: "good",
  version: "1.2.0",
  source: "installed",
  state: "ready",
  reason: null,
  disabledByAdmin: false,
  ...extra,
});

const run = (actions: InstallAction[], from: InstallState = { phase: "idle" }) => actions.reduce(installReducer, from);

describe("installReducer", () => {
  const open: InstallAction = { type: "open", name: "tansu-plugin-good", verified: true };

  it("goes from the dry run through confirmation and install to the restart and the result", () => {
    const checking = run([open]);
    expect(checking).toEqual({ phase: "checking", name: "tansu-plugin-good", version: "latest", verified: true });
    const confirm = run([{ type: "checked", check }], checking);
    expect(confirm).toEqual({ phase: "confirm", check, verified: true });
    const restarting = run([{ type: "confirm" }, { type: "accepted" }], confirm);
    expect(restarting).toMatchObject({ phase: "restarting", check });
    expect(closable(restarting)).toBe(false);
    expect(run([{ type: "close" }], restarting)).toBe(restarting);
    expect(run([{ type: "restarted", plugin: row() }], restarting)).toEqual({ phase: "done", check });
    expect(run([{ type: "close" }], { phase: "done", check })).toEqual({ phase: "idle" });
  });

  it("reports a disabled plugin, a rollback, a timeout and a refusal with its code", () => {
    const restarting = run([open, { type: "checked", check }, { type: "confirm" }, { type: "accepted" }]);
    expect(run([{ type: "restarted", plugin: row({ state: "disabled", reason: "setup threw" }) }], restarting)).toEqual(
      {
        phase: "failed",
        code: "disabled",
        detail: "setup threw",
        check,
      },
    );
    for (const plugin of [null, row({ version: "1.0.0" })])
      expect(run([{ type: "restarted", plugin }], restarting)).toMatchObject({ phase: "failed", code: "rolled_back" });
    expect(run([{ type: "timeout" }], restarting)).toMatchObject({ phase: "failed", code: "timeout", check });
    expect(run([open, { type: "refused", code: "not_found", detail: "x" }])).toEqual({
      phase: "failed",
      code: "not_found",
      detail: "x",
      check: null,
    });
    const installing = run([open, { type: "checked", check }, { type: "confirm" }]);
    expect(run([{ type: "refused", code: "native_code", detail: null }], installing)).toMatchObject({ check });
  });

  it("ignores actions that do not fit the phase, and never confirms what cannot be installed", () => {
    const idle: InstallState = { phase: "idle" };
    for (const action of [
      { type: "checked", check },
      { type: "confirm" },
      { type: "accepted" },
      { type: "refused", code: "x", detail: null },
      { type: "restarted", plugin: null },
      { type: "timeout" },
    ] as InstallAction[])
      expect(installReducer(idle, action)).toBe(idle);
    const checking = run([open]);
    expect(installReducer(checking, open)).toBe(checking);
    const blocked = run([{ type: "checked", check: { ...check, installable: false } }], checking);
    expect(installReducer(blocked, { type: "confirm" })).toBe(blocked);
  });
});

type Call = { url: string; init?: RequestInit };

function fetchOf(...answers: (Response | Error)[]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, ...(init ? { init } : {}) });
    const answer = answers.shift() ?? new Error("no answer left");
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { fetch, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("installStep", () => {
  it("runs the dry run, then the install, and waits on the admin in between", async () => {
    const dry = fetchOf(json(check));
    const checking: InstallState = { phase: "checking", name: "tansu-plugin-good", version: "latest", verified: false };
    expect(await installStep(checking, dry.fetch)).toEqual({ type: "checked", check });
    expect(dry.calls[0]?.url).toBe("/api/_tansu/plugins/install/check");
    expect(JSON.parse(String(dry.calls[0]?.init?.body))).toEqual({ name: "tansu-plugin-good", version: "latest" });
    expect(installStep({ phase: "confirm", check, verified: false }, dry.fetch)).toBeNull();
    expect(installStep({ phase: "idle" }, dry.fetch)).toBeNull();

    const install = fetchOf(json({ restarting: true }, 202));
    expect(await installStep({ phase: "installing", check, verified: false }, install.fetch)).toEqual({
      type: "accepted",
    });
    expect(JSON.parse(String(install.calls[0]?.init?.body))).toEqual({ name: "tansu-plugin-good", version: "1.2.0" });
  });

  it("turns an error answer into its code, and a network failure into network", async () => {
    const checking: InstallState = { phase: "checking", name: "x", version: "1", verified: false };
    const refused = fetchOf(json({ error: { code: "not_found", message: "x is not on the registry" } }, 404));
    expect(await installStep(checking, refused.fetch)).toEqual({
      type: "refused",
      code: "not_found",
      detail: "x is not on the registry",
    });
    expect(await installStep(checking, fetchOf(new Response("<html>", { status: 500 })).fetch)).toEqual({
      type: "refused",
      code: "unknown",
      detail: null,
    });
    expect(
      await installStep({ phase: "installing", check, verified: false }, fetchOf(new TypeError("x")).fetch),
    ).toEqual({ type: "refused", code: "network", detail: null });
  });

  it("follows the restart", async () => {
    const restart = fetchOf(json({ plugins: [row()] }));
    expect(
      await installStep({ phase: "restarting", check, verified: false }, restart.fetch, { sleep: async () => {} }),
    ).toEqual({ type: "restarted", plugin: row() });
  });
});

describe("awaitRestart", () => {
  const fast = { sleep: async () => {} };

  it("ignores the old process until the server goes away, then reads the new one", async () => {
    const { fetch, calls } = fetchOf(
      json({ plugins: [row({ version: "1.0.0" })] }),
      new TypeError("connection refused"),
      json({ error: { code: "starting" } }, 503),
      json({ plugins: [row({ version: "1.0.0" })] }),
    );
    expect(await awaitRestart(fetch, check, fast)).toEqual({ type: "restarted", plugin: row({ version: "1.0.0" }) });
    expect(calls).toHaveLength(4);
    expect(calls[0]?.url).toBe("/api/_tansu/plugins");
  });

  it("answers as soon as the version asked for runs, and lists a missing package as null", async () => {
    expect(await awaitRestart(fetchOf(json({ plugins: [row()] })).fetch, check, fast)).toMatchObject({
      plugin: { version: "1.2.0" },
    });
    expect(await awaitRestart(fetchOf(new TypeError("x"), json({ plugins: [] })).fetch, check, fast)).toEqual({
      type: "restarted",
      plugin: null,
    });
    expect(await awaitRestart(fetchOf(new TypeError("x"), new Response("nope")).fetch, check, fast)).toEqual({
      type: "restarted",
      plugin: null,
    });
  });

  it("gives up after the timeout", async () => {
    let clock = 0;
    const down = async () => {
      throw new TypeError("down");
    };
    const answer = await awaitRestart(down, check, {
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      intervalMs: 1000,
      timeoutMs: 5000,
    });
    expect(answer).toEqual({ type: "timeout" });
    expect(clock).toBe(5000);
  });
});

describe("InstallDialogView", () => {
  const view = (state: InstallState, language: "en" | "it" = "en") =>
    render(<InstallDialogView state={state} dispatch={() => {}} onReload={() => {}} />, language);

  it("shows the dry run, the unverified warning and the trust statement before install", async () => {
    const html = await view({ phase: "confirm", check, verified: false });
    expect(html).toContain('<dialog tabindex="-1" aria-labelledby="install-dialog-title"');
    expect(html).toContain("Install tansu-plugin-good 1.2.0");
    expect(html).toContain("greeting@1: available");
    expect(html).toContain("other@1: missing");
    expect(html).toContain("x@1");
    expect(html).toContain("Not verified");
    expect(html).toContain("full access to all the data");
    expect(html).not.toContain('disabled=""');
    const verified = await view({ phase: "confirm", check: { ...check, plugin: null }, verified: true });
    expect(verified).not.toContain("Not verified");
  });

  it("names an upgrade and blocks what cannot be installed", async () => {
    const html = await view(
      {
        phase: "confirm",
        check: {
          ...check,
          installed: "1.0.0",
          installable: false,
          reason: "requires other@1, which no installed plugin provides",
          plugin: check.plugin && {
            ...check.plugin,
            engines: null,
            enginesSatisfied: false,
            provides: [],
            requires: [],
          },
        },
        verified: true,
      },
      "it",
    );
    expect(html).toContain("Aggiorna tansu-plugin-good da 1.0.0 a 1.2.0");
    expect(html).toContain("Questa versione non si può installare: requires other@1");
    expect(html).toContain("(non questa versione)");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Aggiorna<\/button>/);
  });

  it("shows each later phase, with no close button while the change runs", async () => {
    expect(await view({ phase: "idle" })).toBe("");
    expect(await view({ phase: "checking", name: "x", version: "latest", verified: false })).toContain("Checking x");
    const installing = await view({ phase: "installing", check, verified: true });
    expect(installing).toContain("npm is downloading");
    expect(installing).not.toContain("Close");
    expect(await view({ phase: "restarting", check, verified: true })).toContain("Restarting the server");
    const done = await view({ phase: "done", check });
    expect(done).toContain("tansu-plugin-good 1.2.0 is installed and running.");
    expect(done).toContain("Reload Tansu");
    const rolledBack = await view({ phase: "failed", code: "rolled_back", detail: null, check });
    expect(rolledBack).toContain("previous plugins were restored");
    expect(rolledBack).toContain("Close");
    const disabled = await view({ phase: "failed", code: "disabled", detail: "setup threw", check });
    expect(disabled).toContain("setup threw");
    expect(await view({ phase: "failed", code: "teapot", detail: null, check: null })).toContain("The install failed.");
  });
});

describe("followInstall", () => {
  it("dispatches the answer of the phase's request, and drops it once stopped", async () => {
    const seen: InstallAction[] = [];
    const checking: InstallState = { phase: "checking", name: "x", version: "latest", verified: false };
    followInstall(checking, (action) => seen.push(action), fetchOf(json(check)).fetch);
    followInstall(checking, (action) => seen.push(action), fetchOf(json(check)).fetch)();
    followInstall({ phase: "idle" }, (action) => seen.push(action));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual([{ type: "checked", check }]);
  });
});

describe("the catalog's install buttons", () => {
  it("offers install, upgrade or nothing, and opens the dialog from a row", async () => {
    const base = { name: "p", description: null, version: "1.2.0", verified: false };
    expect(rowAction({ ...base, installed: null })).toBe("install");
    expect(rowAction({ ...base, installed: "1.0.0" })).toBe("upgrade");
    expect(rowAction({ ...base, installed: "1.2.0" })).toBeNull();
    const html = await render(
      <PluginCatalogView
        state={{
          phase: "ready",
          catalog: {
            plugins: [
              { ...base, name: "a", installed: null },
              { ...base, name: "b", installed: "1.0.0" },
              { ...base, name: "c", installed: "1.2.0" },
            ],
            fetchedAt: "2030-01-01T00:00:00Z",
            stale: false,
          },
        }}
      />,
    );
    expect(html.match(/>Install</g)).toHaveLength(1);
    expect(html.match(/>Upgrade</g)).toHaveLength(1);
    expect(await render(<InstallByName dispatch={() => {}} />)).toContain("Install a package by name");
  });

  it("opens the dialog for a typed name, unverified, and nothing for an empty field", async () => {
    expect(openByName("  @acme/tansu-plugin-x ")).toEqual({
      type: "open",
      name: "@acme/tansu-plugin-x",
      verified: false,
    });
    expect(openByName("   ")).toBeNull();
    expect(openByName(null)).toBeNull();
    const opened: InstallAction[] = [];
    let prevented = 0;
    const event = (value: unknown) => ({
      preventDefault: () => prevented++,
      currentTarget: { elements: { namedItem: (name: string) => (name === "package" ? { value } : null) } },
    });
    submitByName((action) => opened.push(action))(event("tansu-plugin-x"));
    submitByName((action) => opened.push(action))(event(""));
    expect(opened).toEqual([{ type: "open", name: "tansu-plugin-x", verified: false }]);
    expect(prevented).toBe(2);
    expect(openRow({ name: "p", description: null, version: "1.2.0", verified: true, installed: null })).toEqual({
      type: "open",
      name: "p",
      version: "1.2.0",
      verified: true,
    });
    // Before its effects run, the section shows the catalog loading and the name field, and no dialog.
    const html = await render(<PluginCatalog />);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Install a package by name");
    expect(html).not.toContain("<dialog");
  });
});
