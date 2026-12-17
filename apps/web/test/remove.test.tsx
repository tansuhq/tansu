import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import type { LoadedPlugin } from "../src/settings/install.ts";
import { followRemove, ManagePlugins, ManagePluginsView, RemoveDialogView } from "../src/settings/ManagePlugins.tsx";
import {
  type Leftover,
  type PluginsDataState,
  type RemoveAction,
  type RemoveState,
  removeReducer,
  removeStep,
  startPluginsData,
} from "../src/settings/remove.ts";

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

const plugin: LoadedPlugin = {
  package: "tansu-plugin-notes",
  pluginId: "notes",
  version: "1.0.0",
  source: "installed",
  state: "ready",
  reason: null,
  disabledByAdmin: false,
};
const leftover: Leftover = {
  pluginId: "notes",
  package: "tansu-plugin-notes",
  tables: [
    { name: "notes_entries", rows: 1, bytes: 8192 },
    { name: "notes_tags", rows: 3, bytes: null },
  ],
  settings: true,
};

const run = (actions: RemoveAction[], from: RemoveState = { phase: "idle" }) => actions.reduce(removeReducer, from);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function fetchOf(...answers: (Response | Error)[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, ...(init ? { init } : {}) });
    const answer = answers.shift() ?? new Error("no answer left");
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { fetch, calls };
}

describe("removeReducer", () => {
  it("uninstalls after confirmation, through the restart", () => {
    const restarting = run([{ type: "askUninstall", plugin }, { type: "confirm" }, { type: "accepted" }]);
    expect(restarting).toEqual({ phase: "restarting", plugin });
    expect(run([{ type: "close" }], restarting)).toBe(restarting);
    expect(run([{ type: "restarted", plugin: null }], restarting)).toEqual({
      phase: "done",
      what: "uninstalled",
      name: "tansu-plugin-notes",
    });
    expect(run([{ type: "restarted", plugin }], restarting)).toMatchObject({ phase: "failed", code: "rolled_back" });
    expect(run([{ type: "timeout" }], restarting)).toMatchObject({ code: "timeout" });
  });

  it("purges after confirmation, and reports refusals", () => {
    const purging = run([{ type: "askPurge", leftover }, { type: "confirm" }]);
    expect(purging).toEqual({ phase: "purging", leftover });
    expect(run([{ type: "purged" }], purging)).toEqual({ phase: "done", what: "purged", name: "notes" });
    expect(run([{ type: "refused", code: "backup_failed", detail: "x" }], purging)).toEqual({
      phase: "failed",
      code: "backup_failed",
      detail: "x",
    });
    expect(run([{ type: "close" }], run([{ type: "askPurge", leftover }]))).toEqual({ phase: "idle" });
  });

  it("disables or enables after confirmation, through the restart", () => {
    const restarting = run([{ type: "askSwitch", plugin, disable: true }, { type: "confirm" }, { type: "accepted" }]);
    expect(restarting).toEqual({ phase: "switchRestarting", plugin, disable: true });
    expect(run([{ type: "close" }], restarting)).toBe(restarting);
    expect(run([{ type: "restarted", plugin: { ...plugin, disabledByAdmin: true } }], restarting)).toEqual({
      phase: "done",
      what: "disabled",
      name: "notes",
    });
    expect(run([{ type: "restarted", plugin }], restarting)).toMatchObject({ phase: "failed", code: "not_applied" });
    expect(run([{ type: "timeout" }], restarting)).toMatchObject({ code: "timeout" });
    const enabling = run([
      { type: "askSwitch", plugin: { ...plugin, pluginId: null }, disable: false },
      { type: "confirm" },
    ]);
    expect(run([{ type: "switched" }], enabling)).toEqual({
      phase: "done",
      what: "enabled",
      name: "tansu-plugin-notes",
    });
    expect(run([{ type: "refused", code: "required", detail: "x" }], enabling)).toMatchObject({ code: "required" });
  });

  it("ignores actions that do not fit the phase", () => {
    const idle: RemoveState = { phase: "idle" };
    for (const action of [
      { type: "confirm" },
      { type: "accepted" },
      { type: "purged" },
      { type: "refused", code: "x", detail: null },
      { type: "restarted", plugin: null },
      { type: "timeout" },
      { type: "switched" },
    ] as RemoveAction[])
      expect(removeReducer(idle, action)).toBe(idle);
    const asking = run([{ type: "askUninstall", plugin }]);
    expect(removeReducer(asking, { type: "askPurge", leftover })).toBe(asking);
    expect(removeReducer(asking, { type: "askUninstall", plugin })).toBe(asking);
    expect(removeReducer(asking, { type: "askSwitch", plugin, disable: true })).toBe(asking);
  });
});

describe("removeStep", () => {
  it("posts the uninstall and the purge, and waits for the package to go", async () => {
    const uninstall = fetchOf(json({ restarting: true }, 202));
    expect(await removeStep({ phase: "uninstalling", plugin }, uninstall.fetch)).toEqual({ type: "accepted" });
    expect(uninstall.calls[0]?.url).toBe("/api/_tansu/plugins/uninstall");
    expect(JSON.parse(String(uninstall.calls[0]?.init?.body))).toEqual({ name: "tansu-plugin-notes" });

    const purge = fetchOf(json({ pluginId: "notes", tables: [] }));
    expect(await removeStep({ phase: "purging", leftover }, purge.fetch)).toEqual({ type: "purged" });
    expect(JSON.parse(String(purge.calls[0]?.init?.body))).toEqual({ pluginId: "notes" });

    // The old process still lists the plugin; once it is gone, the new one does not.
    const restart = fetchOf(json({ plugins: [plugin] }), json({ plugins: [] }));
    expect(await removeStep({ phase: "restarting", plugin }, restart.fetch, { sleep: async () => {} })).toEqual({
      type: "restarted",
      plugin: null,
    });
    expect(removeStep({ phase: "idle" }, restart.fetch)).toBeNull();
  });

  it("posts the switch, and waits for the new process to show it", async () => {
    const disable = fetchOf(json({ restarting: true }, 202));
    expect(await removeStep({ phase: "switching", plugin, disable: true }, disable.fetch)).toEqual({
      type: "accepted",
    });
    expect(disable.calls[0]?.url).toBe("/api/_tansu/plugins/disable");
    expect(JSON.parse(String(disable.calls[0]?.init?.body))).toEqual({ pluginId: "notes" });
    const unchanged = fetchOf(json({ restarting: false }));
    expect(await removeStep({ phase: "switching", plugin, disable: false }, unchanged.fetch)).toEqual({
      type: "switched",
    });
    expect(unchanged.calls[0]?.url).toBe("/api/_tansu/plugins/enable");
    const refused = fetchOf(json({ error: { code: "required", message: "dial needs it" } }, 409));
    expect(await removeStep({ phase: "switching", plugin, disable: true }, refused.fetch)).toMatchObject({
      code: "required",
      detail: "dial needs it",
    });
    expect(
      await removeStep({ phase: "switching", plugin, disable: true }, fetchOf(new TypeError("x")).fetch),
    ).toMatchObject({ code: "network" });
    const off = { ...plugin, disabledByAdmin: true };
    const restart = fetchOf(json({ plugins: [plugin] }), json({ plugins: [off] }));
    expect(
      await removeStep({ phase: "switchRestarting", plugin, disable: true }, restart.fetch, { sleep: async () => {} }),
    ).toEqual({ type: "restarted", plugin: off });
  });

  it("turns refusals and network failures into codes", async () => {
    const refused = fetchOf(json({ error: { code: "installed", message: "uninstall it first" } }, 409));
    expect(await removeStep({ phase: "purging", leftover }, refused.fetch)).toEqual({
      type: "refused",
      code: "installed",
      detail: "uninstall it first",
    });
    expect(await removeStep({ phase: "uninstalling", plugin }, fetchOf(new TypeError("x")).fetch)).toEqual({
      type: "refused",
      code: "network",
      detail: null,
    });
    expect(await removeStep({ phase: "purging", leftover }, fetchOf(new TypeError("x")).fetch)).toMatchObject({
      code: "network",
    });
    expect(await removeStep({ phase: "uninstalling", plugin }, fetchOf(json({}, 404)).fetch)).toMatchObject({
      code: "unknown",
    });
  });
});

describe("startPluginsData", () => {
  it("reads every loaded plugin and the leftovers, and fails on either refusal", async () => {
    const states: PluginsDataState[] = [];
    const push = (state: PluginsDataState) => states.push(state);
    const standard = { ...plugin, package: "@tansuhq/plugin-x", source: "standard" as const };
    startPluginsData(fetchOf(json({ plugins: [plugin, standard] }), json({ leftovers: [leftover] })).fetch, push);
    startPluginsData(fetchOf(json({ plugins: [] }), json({}, 403)).fetch, push);
    startPluginsData(fetchOf(new TypeError("x")).fetch, push);
    startPluginsData(fetchOf(json({ plugins: [] }), json({ leftovers: [] })).fetch, push)();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(states).toHaveLength(3);
    expect(states).toContainEqual({ phase: "ready", data: { plugins: [plugin, standard], leftovers: [leftover] } });
    expect(states.filter((state) => state.phase === "failed")).toHaveLength(2);
  });
});

describe("ManagePluginsView", () => {
  it("lists plugins with their switch, Uninstall for installed ones, and leftovers with Delete data", async () => {
    const disabled = { ...plugin, package: "tansu-plugin-off", state: "disabled" as const, reason: "setup threw" };
    const off = { ...plugin, package: "tansu-plugin-asleep", state: "disabled" as const, disabledByAdmin: true };
    const standard = { ...plugin, package: "@tansuhq/plugin-core-thing", source: "standard" as const };
    const nameless = { ...disabled, package: "(unnamed #0) /x", pluginId: null };
    const html = await render(
      <ManagePluginsView
        state={{
          phase: "ready",
          data: { plugins: [plugin, disabled, off, standard, nameless], leftovers: [leftover] },
        }}
      />,
    );
    expect(html).toContain("tansu-plugin-notes");
    expect(html).toContain("Disabled: setup threw");
    expect(html).toContain("Disabled by an admin");
    expect(html).toContain(">Standard<");
    expect(html.match(/>Uninstall</g)).toHaveLength(4);
    expect(html.match(/>Disable</g)).toHaveLength(3);
    expect(html.match(/>Enable</g)).toHaveLength(1);
    expect(html).toContain("notes_entries: 1 row, 8 kB");
    expect(html).toContain("notes_tags: 3 rows, —");
    expect(html).toContain("Its settings are kept too.");
    expect(html).toContain("Delete data");
  });

  it("says when nothing is installed or left, while loading, on failure, and in Italian", async () => {
    const empty = await render(<ManagePluginsView state={{ phase: "ready", data: { plugins: [], leftovers: [] } }} />);
    expect(empty).toContain("No plugin is loaded.");
    expect(empty).not.toContain("Left behind");
    expect(await render(<ManagePluginsView state={{ phase: "loading" }} />)).toContain('aria-busy="true"');
    expect(await render(<ManagePluginsView state={{ phase: "failed" }} />)).toContain('role="alert"');
    const it_ = await render(
      <ManagePluginsView
        state={{
          phase: "ready",
          data: { plugins: [], leftovers: [{ ...leftover, package: null, settings: false }] },
        }}
      />,
      "it",
    );
    expect(it_).toContain("notes_tags: 3 righe");
    expect(it_).toContain(">notes<");
  });
});

describe("RemoveDialogView", () => {
  const view = (state: RemoveState) =>
    render(<RemoveDialogView state={state} dispatch={() => {}} onReload={() => {}} />);

  it("asks before an uninstall or a purge, naming what goes", async () => {
    const uninstall = await view({ phase: "confirmUninstall", plugin });
    expect(uninstall).toContain("Uninstall tansu-plugin-notes");
    expect(uninstall).toContain("Its tables and settings stay");
    const purge = await view({ phase: "confirmPurge", leftover });
    expect(purge).toContain("Delete the data of tansu-plugin-notes");
    expect(purge).toContain("notes_entries, notes_tags");
    expect(await view({ phase: "confirmPurge", leftover: { ...leftover, package: null, tables: [] } })).toContain("—");
    const disable = await view({ phase: "confirmSwitch", plugin, disable: true });
    expect(disable).toContain("Disable tansu-plugin-notes");
    expect(disable).toContain("stays installed with its data");
    expect(disable).toContain("text-bad");
    const enable = await view({ phase: "confirmSwitch", plugin, disable: false });
    expect(enable).toContain("Enable tansu-plugin-notes");
    expect(enable).toContain("loads the plugin again");
    expect(enable).not.toContain("text-bad");
  });

  it("shows progress without a close button, then the result", async () => {
    expect(await view({ phase: "idle" })).toBe("");
    const uninstalling = await view({ phase: "uninstalling", plugin });
    expect(uninstalling).toContain("npm is removing the package");
    expect(uninstalling).not.toContain(">Close<");
    expect(await view({ phase: "restarting", plugin })).toContain("Restarting the server");
    expect(await view({ phase: "purging", leftover })).toContain("then deleting");
    expect(await view({ phase: "done", what: "uninstalled", name: "x" })).toContain("x is uninstalled.");
    expect(await view({ phase: "done", what: "purged", name: "notes" })).toContain("The data of notes is deleted.");
    expect(await view({ phase: "switching", plugin, disable: true })).toContain("Saving");
    expect(await view({ phase: "switchRestarting", plugin, disable: false })).toContain("Restarting the server");
    expect(await view({ phase: "done", what: "disabled", name: "notes" })).toContain("notes is disabled.");
    expect(await view({ phase: "done", what: "enabled", name: "notes" })).toContain("notes is enabled.");
    expect(await view({ phase: "failed", code: "required", detail: "dial needs it" })).toContain(
      "Other plugins need this one",
    );
    const failed = await view({ phase: "failed", code: "standard_plugin", detail: "ships with Tansu" });
    expect(failed).toContain("cannot be uninstalled");
    expect(failed).toContain("ships with Tansu");
    expect(await view({ phase: "failed", code: "teapot", detail: null })).toContain("The install failed.");
  });
});

describe("ManagePlugins", () => {
  it("renders loading before its effects run, and follows the phase's request", async () => {
    expect(await render(<ManagePlugins />)).toContain('aria-busy="true"');
    const seen: RemoveAction[] = [];
    followRemove({ phase: "purging", leftover }, (action) => seen.push(action), fetchOf(json({})).fetch);
    followRemove({ phase: "purging", leftover }, (action) => seen.push(action), fetchOf(json({})).fetch)();
    followRemove({ phase: "idle" }, (action) => seen.push(action));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual([{ type: "purged" }]);
  });
});
