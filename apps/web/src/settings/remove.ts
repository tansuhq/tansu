// Uninstall and purge (M2-08) in Settings → Plugins. Uninstall goes through
// POST /api/_tansu/plugins/uninstall and the same restart as an install;
// purge drops what an uninstalled plugin left, through
// POST /api/_tansu/plugins/purge. The admin's switch turns a
// plugin off or on through POST /api/_tansu/plugins/{disable,enable} and the
// same restart. All three ask the admin first.

import { awaitRestart, type LoadedPlugin, network, post, type RestartOptions, refusal } from "./install.ts";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type LeftoverTable = { name: string; rows: number; bytes: number | null };
export type Leftover = { pluginId: string; package: string | null; tables: LeftoverTable[]; settings: boolean };

export type RemoveState =
  | { phase: "idle" }
  | { phase: "confirmUninstall"; plugin: LoadedPlugin }
  | { phase: "uninstalling"; plugin: LoadedPlugin }
  | { phase: "restarting"; plugin: LoadedPlugin }
  | { phase: "confirmPurge"; leftover: Leftover }
  | { phase: "purging"; leftover: Leftover }
  | { phase: "confirmSwitch"; plugin: LoadedPlugin; disable: boolean }
  | { phase: "switching"; plugin: LoadedPlugin; disable: boolean }
  | { phase: "switchRestarting"; plugin: LoadedPlugin; disable: boolean }
  | { phase: "done"; what: "uninstalled" | "purged" | "disabled" | "enabled"; name: string }
  | { phase: "failed"; code: string; detail: string | null };

export type RemoveAction =
  | { type: "askUninstall"; plugin: LoadedPlugin }
  | { type: "askPurge"; leftover: Leftover }
  | { type: "askSwitch"; plugin: LoadedPlugin; disable: boolean }
  | { type: "switched" }
  | { type: "confirm" }
  | { type: "accepted" }
  | { type: "purged" }
  | { type: "refused"; code: string; detail: string | null }
  | { type: "restarted"; plugin: LoadedPlugin | null }
  | { type: "timeout" }
  | { type: "close" };

export const removeClosable = (state: RemoveState) =>
  !["uninstalling", "restarting", "purging", "switching", "switchRestarting"].includes(state.phase);

const switchedName = (plugin: LoadedPlugin) => plugin.pluginId ?? plugin.package;

export function removeReducer(state: RemoveState, action: RemoveAction): RemoveState {
  switch (action.type) {
    case "askUninstall":
      return state.phase === "idle" ? { phase: "confirmUninstall", plugin: action.plugin } : state;
    case "askPurge":
      return state.phase === "idle" ? { phase: "confirmPurge", leftover: action.leftover } : state;
    case "askSwitch":
      return state.phase === "idle"
        ? { phase: "confirmSwitch", plugin: action.plugin, disable: action.disable }
        : state;
    case "close":
      return removeClosable(state) ? { phase: "idle" } : state;
    case "confirm":
      if (state.phase === "confirmUninstall") return { phase: "uninstalling", plugin: state.plugin };
      if (state.phase === "confirmPurge") return { phase: "purging", leftover: state.leftover };
      if (state.phase === "confirmSwitch") return { ...state, phase: "switching" };
      return state;
    case "accepted":
      if (state.phase === "switching") return { ...state, phase: "switchRestarting" };
      return state.phase === "uninstalling" ? { phase: "restarting", plugin: state.plugin } : state;
    case "switched":
      // Already as asked: nothing to restart.
      return state.phase === "switching"
        ? { phase: "done", what: state.disable ? "disabled" : "enabled", name: switchedName(state.plugin) }
        : state;
    case "purged":
      return state.phase === "purging" ? { phase: "done", what: "purged", name: state.leftover.pluginId } : state;
    case "refused":
      return state.phase === "uninstalling" || state.phase === "purging" || state.phase === "switching"
        ? { phase: "failed", code: action.code, detail: action.detail }
        : state;
    case "restarted":
      if (state.phase === "switchRestarting")
        return action.plugin?.disabledByAdmin === state.disable
          ? { phase: "done", what: state.disable ? "disabled" : "enabled", name: switchedName(state.plugin) }
          : { phase: "failed", code: "not_applied", detail: null };
      if (state.phase !== "restarting") return state;
      // Still loaded after the restart: the supervisor restored the previous plugins.
      return action.plugin
        ? { phase: "failed", code: "rolled_back", detail: null }
        : { phase: "done", what: "uninstalled", name: state.plugin.package };
    case "timeout":
      return state.phase === "restarting" || state.phase === "switchRestarting"
        ? { phase: "failed", code: "timeout", detail: null }
        : state;
  }
}

/** The request the current phase waits on, as the action its answer leads to; null when it waits on the admin. */
export function removeStep(
  state: RemoveState,
  fetch: Fetch,
  options: RestartOptions = {},
): Promise<RemoveAction> | null {
  if (state.phase === "uninstalling")
    return fetch("/api/_tansu/plugins/uninstall", post({ name: state.plugin.package })).then(
      (response): Promise<RemoveAction> | RemoveAction =>
        response.status === 202 ? { type: "accepted" } : refusal(response),
      network,
    );
  if (state.phase === "restarting")
    return awaitRestart(fetch, { package: state.plugin.package, version: "" }, options, (plugin) => plugin === null);
  if (state.phase === "switching")
    return fetch(
      `/api/_tansu/plugins/${state.disable ? "disable" : "enable"}`,
      post({ pluginId: state.plugin.pluginId }),
    ).then(
      (response): Promise<RemoveAction> | RemoveAction =>
        response.status === 202 ? { type: "accepted" } : response.ok ? { type: "switched" } : refusal(response),
      network,
    );
  if (state.phase === "switchRestarting") {
    const { disable } = state;
    return awaitRestart(
      fetch,
      { package: state.plugin.package, version: "" },
      options,
      (plugin) => plugin?.disabledByAdmin === disable,
    );
  }
  if (state.phase === "purging")
    return fetch("/api/_tansu/plugins/purge", post({ pluginId: state.leftover.pluginId })).then(
      (response): Promise<RemoveAction> | RemoveAction => (response.ok ? { type: "purged" } : refusal(response)),
      network,
    );
  return null;
}

/** Every loaded plugin, standard ones included, and what uninstalled ones left. */
export type PluginsData = { plugins: LoadedPlugin[]; leftovers: Leftover[] };
export type PluginsDataState = { phase: "loading" } | { phase: "failed" } | { phase: "ready"; data: PluginsData };

const READ = { credentials: "same-origin" as const, headers: { accept: "application/json" } };

/** Loads the loaded plugins and the leftovers into `report`; the returned function drops a late answer. */
export function startPluginsData(fetch: Fetch, report: (state: PluginsDataState) => void): () => void {
  let live = true;
  Promise.all([fetch("/api/_tansu/plugins", READ), fetch("/api/_tansu/plugins/leftovers", READ)])
    .then(async ([plugins, leftovers]): Promise<PluginsDataState> => {
      if (!plugins.ok || !leftovers.ok) return { phase: "failed" };
      const { plugins: rows } = (await plugins.json()) as { plugins: LoadedPlugin[] };
      const { leftovers: left } = (await leftovers.json()) as { leftovers: Leftover[] };
      return { phase: "ready", data: { plugins: rows, leftovers: left } };
    })
    .catch((): PluginsDataState => ({ phase: "failed" }))
    .then((state) => live && report(state));
  return () => {
    live = false;
  };
}
