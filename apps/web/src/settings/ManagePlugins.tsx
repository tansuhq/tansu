import { useEffect, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "../a11y.tsx";
import {
  type PluginsDataState,
  type RemoveAction,
  type RemoveState,
  removeClosable,
  removeReducer,
  removeStep,
  startPluginsData,
} from "./remove.ts";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);
const ACTION = "h-control px-3 text-text underline hover:text-text-muted active:opacity-80";
const BUTTON =
  "h-control border-hairline bg-surface px-4 text-text pressable hover:bg-surface-sunken active:opacity-80 disabled:opacity-50";
const DANGER = "h-control border-hairline bg-surface px-4 text-bad pressable hover:bg-surface-sunken active:opacity-80";

const ERROR_CODES = new Set([
  "installed",
  "not_found",
  "not_installed",
  "standard_plugin",
  "uninstall_failed",
  "backup_failed",
  "rollback_failed",
  "change_pending",
  "rolled_back",
  "timeout",
  "network",
  "required",
  "not_applied",
]);

/** Every loaded plugin with its switch, Uninstall for third-party ones, and what uninstalled ones left, as data in. */
export function ManagePluginsView({
  state,
  dispatch = () => {},
}: {
  state: PluginsDataState;
  dispatch?: (action: RemoveAction) => void;
}) {
  const { t, i18n } = useTranslation();
  if (state.phase === "loading")
    return <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
  if (state.phase === "failed")
    return (
      <p role="alert" className="text-bad">
        {t("auth.failed")}
      </p>
    );
  const { plugins, leftovers } = state.data;
  const size = new Intl.NumberFormat(i18n.language, { style: "unit", unit: "kilobyte", maximumFractionDigits: 0 });
  return (
    <>
      <h3 className="text-base">{t("settings.manage.installed")}</h3>
      {plugins.length === 0 ? (
        <p className="text-text-muted">{t("settings.manage.noneInstalled")}</p>
      ) : (
        <ul className="flex max-w-2xl flex-col gap-1">
          {plugins.map((plugin) => (
            <li key={plugin.package} className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-medium">{plugin.package}</span>
              <span className="text-sm text-text-muted">{plugin.version}</span>
              {plugin.source === "standard" ? (
                <span className="text-sm text-text-muted">{t("settings.manage.standard")}</span>
              ) : null}
              {plugin.disabledByAdmin ? (
                <span className="text-sm text-text-muted">{t("settings.manage.switchedOff")}</span>
              ) : plugin.state === "disabled" ? (
                <span className="text-sm text-bad">
                  {t("settings.manage.disabled", { reason: plugin.reason ?? "" })}
                </span>
              ) : null}
              {plugin.pluginId ? (
                <button
                  type="button"
                  className={ACTION}
                  onClick={() => dispatch({ type: "askSwitch", plugin, disable: !plugin.disabledByAdmin })}
                >
                  {t(plugin.disabledByAdmin ? "settings.manage.enable" : "settings.manage.disable")}
                </button>
              ) : null}
              {plugin.source === "installed" ? (
                <button type="button" className={ACTION} onClick={() => dispatch({ type: "askUninstall", plugin })}>
                  {t("settings.manage.uninstall")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {leftovers.length > 0 ? (
        <>
          <h3 className="text-base">{t("settings.manage.leftovers")}</h3>
          <ul className="flex max-w-2xl flex-col gap-grid">
            {leftovers.map((leftover) => (
              <li key={leftover.pluginId} className="flex flex-col gap-1 border-hairline p-3">
                <span className="font-medium">{leftover.package ?? leftover.pluginId}</span>
                {leftover.tables.length === 0 ? null : (
                  <ul className="text-sm">
                    {leftover.tables.map((table) => (
                      <li key={table.name}>
                        {t("settings.manage.table", {
                          name: table.name,
                          count: table.rows,
                          size: table.bytes === null ? "—" : size.format(Math.ceil(table.bytes / 1024)),
                        })}
                      </li>
                    ))}
                  </ul>
                )}
                {leftover.settings ? <span className="text-sm">{t("settings.manage.settingsLeft")}</span> : null}
                <div>
                  <button type="button" className={ACTION} onClick={() => dispatch({ type: "askPurge", leftover })}>
                    {t("settings.manage.purge")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

const DONE = {
  uninstalled: "settings.manage.uninstalled",
  purged: "settings.manage.purged",
  disabled: "settings.manage.disabledDone",
  enabled: "settings.manage.enabledDone",
} as const;

const confirmLabel = (state: RemoveState) => {
  if (state.phase === "confirmSwitch") return state.disable ? "settings.manage.disable" : "settings.manage.enable";
  return state.phase === "confirmUninstall" ? "settings.manage.uninstall" : "settings.manage.purge";
};

/** The confirmation and progress of an uninstall, a purge or a switch. */
export function RemoveDialogView({
  state,
  dispatch,
  onReload,
}: {
  state: RemoveState;
  dispatch: (action: RemoveAction) => void;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  if (state.phase === "idle") return null;
  let title = "";
  let body: React.ReactNode = null;
  let actions: React.ReactNode = removeClosable(state) ? (
    <button type="button" className={BUTTON} onClick={() => dispatch({ type: "close" })}>
      {t("settings.install.close")}
    </button>
  ) : null;
  if (state.phase === "confirmUninstall" || state.phase === "uninstalling" || state.phase === "restarting") {
    title = t("settings.manage.uninstallTitle", { name: state.plugin.package });
    body =
      state.phase === "confirmUninstall" ? (
        <p>{t("settings.manage.uninstallText")}</p>
      ) : (
        <p role="status" aria-busy="true">
          {t(state.phase === "uninstalling" ? "settings.manage.uninstalling" : "settings.install.restarting")}
        </p>
      );
  } else if (state.phase === "confirmSwitch" || state.phase === "switching" || state.phase === "switchRestarting") {
    const verb = state.disable ? "disable" : "enable";
    title = t(`settings.manage.${verb}Title`, { name: state.plugin.package });
    body =
      state.phase === "confirmSwitch" ? (
        <p>{t(`settings.manage.${verb}Text`)}</p>
      ) : (
        <p role="status" aria-busy="true">
          {t(state.phase === "switching" ? "settings.manage.switching" : "settings.install.restarting")}
        </p>
      );
  } else if (state.phase === "confirmPurge" || state.phase === "purging") {
    title = t("settings.manage.purgeTitle", { name: state.leftover.package ?? state.leftover.pluginId });
    body =
      state.phase === "confirmPurge" ? (
        <p>
          {t("settings.manage.purgeText", {
            tables: state.leftover.tables.map((table) => table.name).join(", ") || "—",
          })}
        </p>
      ) : (
        <p role="status" aria-busy="true">
          {t("settings.manage.purging")}
        </p>
      );
  } else if (state.phase === "done") {
    title = t(DONE[state.what], { name: state.name });
    actions = (
      <button type="button" className={BUTTON} onClick={onReload}>
        {t("settings.install.reload")}
      </button>
    );
  } else {
    title = t("settings.manage.failedTitle");
    body = (
      <>
        <p role="alert" className="text-bad">
          {t(ERROR_CODES.has(state.code) ? `settings.manage.errors.${state.code}` : "settings.install.errors.other")}
        </p>
        {state.detail ? <p className="text-sm text-text-muted">{state.detail}</p> : null}
      </>
    );
  }
  if (state.phase === "confirmUninstall" || state.phase === "confirmPurge" || state.phase === "confirmSwitch")
    actions = (
      <>
        {actions}
        <button
          type="button"
          className={state.phase === "confirmSwitch" && !state.disable ? BUTTON : DANGER}
          onClick={() => dispatch({ type: "confirm" })}
        >
          {t(confirmLabel(state))}
        </button>
      </>
    );
  return (
    <Dialog
      labelledBy="remove-dialog-title"
      onClose={removeClosable(state) ? () => dispatch({ type: "close" }) : undefined}
    >
      <div className="flex max-h-full w-full max-w-xl flex-col gap-grid overflow-y-auto border-hairline bg-surface-raised p-4">
        <h2 id="remove-dialog-title" className="text-lg">
          {title}
        </h2>
        {body}
        <div className="flex justify-end gap-2">{actions}</div>
      </div>
    </Dialog>
  );
}

/** Runs the request the remove dialog's phase waits on and dispatches its answer; the returned function drops a late one. */
export function followRemove(
  state: RemoveState,
  dispatch: (action: RemoveAction) => void,
  fetch: (url: string, init?: RequestInit) => Promise<Response> = browserFetch,
): () => void {
  let live = true;
  removeStep(state, fetch)?.then((action) => live && dispatch(action));
  return () => {
    live = false;
  };
}

const reload = () => globalThis.location.reload();

export function ManagePlugins() {
  const [data, setData] = useState<PluginsDataState>({ phase: "loading" });
  const [remove, dispatch] = useReducer(removeReducer, { phase: "idle" });
  useEffect(() => startPluginsData(browserFetch, setData), []);
  useEffect(() => followRemove(remove, dispatch), [remove]);
  return (
    <>
      <ManagePluginsView state={data} dispatch={dispatch} />
      <RemoveDialogView state={remove} dispatch={dispatch} onReload={reload} />
    </>
  );
}
