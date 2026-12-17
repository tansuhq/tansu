import { useTranslation } from "react-i18next";
import { closable, type InstallAction, type InstallState } from "./install.ts";

const BUTTON =
  "h-control border-hairline bg-surface px-4 text-text pressable hover:bg-surface-sunken active:opacity-80 disabled:opacity-50";
const PRIMARY = "h-control bg-primary px-4 text-primary-text pressable active:opacity-80 disabled:opacity-50";

/** The error codes with their own sentence; any other shows the generic one with the server's words. */
const KNOWN_CODES = new Set([
  "validation",
  "not_found",
  "version_not_found",
  "registry_unreachable",
  "registry_error",
  "plugin_rejected",
  "native_code",
  "theme_rejected",
  "page_css_rejected",
  "install_failed",
  "backup_failed",
  "rollback_failed",
  "change_pending",
  "rolled_back",
  "disabled",
  "timeout",
  "network",
]);

/**
 * The install and upgrade dialog, as data in: what the dry run found, the
 * trust statement, then the install and restart as they happen. `onReload`
 * loads the shell again once the new plugin runs.
 */
export function InstallDialogView({
  state,
  dispatch,
  onReload,
}: {
  state: InstallState;
  dispatch: (action: InstallAction) => void;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  if (state.phase === "idle") return null;
  const check = state.phase === "checking" ? null : state.check;
  const name = state.phase === "checking" ? state.name : (check?.package ?? "");
  const upgrade = check?.installed ? check.installed !== check.version : false;
  const title = check
    ? upgrade
      ? t("settings.install.upgradeTitle", { name, from: check.installed, to: check.version })
      : t("settings.install.installTitle", { name, version: check.version })
    : t("settings.install.checking", { name });
  const close = closable(state) ? (
    <button type="button" className={BUTTON} onClick={() => dispatch({ type: "close" })}>
      {t(state.phase === "confirm" ? "settings.install.cancel" : "settings.install.close")}
    </button>
  ) : null;
  let body: React.ReactNode = null;
  let actions: React.ReactNode = close;
  if (state.phase === "checking")
    body = <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
  else if (state.phase === "confirm") {
    const plugin = state.check.plugin;
    body = (
      <>
        {plugin ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-grid gap-y-1">
            <dt className="text-text-muted">{t("settings.install.kind")}</dt>
            <dd>{plugin.kind}</dd>
            <dt className="text-text-muted">{t("settings.install.engines")}</dt>
            <dd>
              {plugin.engines ?? "—"}{" "}
              {plugin.enginesSatisfied ? null : <span className="text-bad">{t("settings.install.notThisCore")}</span>}
            </dd>
            <dt className="text-text-muted">{t("settings.install.provides")}</dt>
            <dd>{plugin.provides.length ? plugin.provides.join(", ") : "—"}</dd>
            <dt className="text-text-muted">{t("settings.install.requires")}</dt>
            <dd>
              {plugin.requires.length === 0 ? (
                "—"
              ) : (
                <ul>
                  {plugin.requires.map(({ contract, satisfied }) => (
                    <li key={contract} className={satisfied ? undefined : "text-bad"}>
                      {contract}: {t(satisfied ? "settings.install.satisfied" : "settings.install.missing")}
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </dl>
        ) : null}
        {state.check.installable ? null : (
          <p role="alert" className="text-bad">
            {t("settings.install.notInstallable", { reason: state.check.reason ?? "" })}
          </p>
        )}
        {state.verified ? null : <p className="text-bad">{t("settings.catalog.unverified")}</p>}
        <p>{t("settings.install.trust")}</p>
      </>
    );
    actions = (
      <>
        {close}
        <button
          type="button"
          className={PRIMARY}
          disabled={!state.check.installable}
          onClick={() => dispatch({ type: "confirm" })}
        >
          {t(upgrade ? "settings.install.upgrade" : "settings.install.install")}
        </button>
      </>
    );
  } else if (state.phase === "installing" || state.phase === "restarting")
    body = (
      <p role="status" aria-busy="true">
        {t(state.phase === "installing" ? "settings.install.installing" : "settings.install.restarting")}
      </p>
    );
  else if (state.phase === "done") {
    body = <p role="status">{t("settings.install.done", { name, version: state.check.version })}</p>;
    actions = (
      <button type="button" className={PRIMARY} onClick={onReload}>
        {t("settings.install.reload")}
      </button>
    );
  } else if (state.phase === "failed")
    body = (
      <>
        <p role="alert" className="text-bad">
          {t(KNOWN_CODES.has(state.code) ? `settings.install.errors.${state.code}` : "settings.install.errors.other")}
        </p>
        {state.detail ? <p className="text-sm text-text-muted">{state.detail}</p> : null}
      </>
    );
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="install-dialog-title"
      className="fixed inset-0 z-10 flex items-center justify-center bg-background/80 p-grid"
    >
      <div className="flex w-full max-w-xl flex-col gap-grid border-hairline bg-surface-raised p-4">
        <h2 id="install-dialog-title" className="text-lg">
          {title}
        </h2>
        {body}
        <div className="flex justify-end gap-2">{actions}</div>
      </div>
    </div>
  );
}
