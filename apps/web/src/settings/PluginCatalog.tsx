import { type FormEvent, useEffect, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";
import { InstallDialogView } from "./InstallDialog.tsx";
import { type InstallAction, type InstallState, installReducer, installStep } from "./install.ts";
import { type CatalogPlugin, type CatalogState, startCatalog } from "./plugin-catalog.ts";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

const ACTION = "h-control px-3 text-text underline hover:text-text-muted active:opacity-80";
const CONTROL = "h-control w-full max-w-xs border-hairline bg-surface px-2 text-base text-text";

/** What a catalog row offers: install, upgrade to the latest, or nothing when it runs the latest. */
export function rowAction(plugin: CatalogPlugin): "install" | "upgrade" | null {
  if (!plugin.installed) return "install";
  return plugin.installed === plugin.version ? null : "upgrade";
}

/** The dialog a row's button opens: its latest version, with its verified mark. */
export const openRow = (plugin: CatalogPlugin): InstallAction => ({
  type: "open",
  name: plugin.name,
  version: plugin.version,
  verified: plugin.verified,
});

/** The registry's plugins, as data in: verified ones first, the others with a warning. */
export function PluginCatalogView({
  state,
  dispatch = () => {},
}: {
  state: CatalogState;
  dispatch?: (action: InstallAction) => void;
}) {
  const { t, i18n } = useTranslation();
  if (state.phase === "loading")
    return <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
  if (state.phase === "failed")
    return (
      <p role="alert" className="text-bad">
        {t(state.reason === "unreachable" ? "settings.catalog.unreachable" : "auth.failed")}
      </p>
    );
  const { plugins, stale, fetchedAt } = state.catalog;
  return (
    <>
      {stale ? (
        <p role="status" className="text-sm text-text-muted">
          {t("settings.catalog.stale", {
            when: new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(
              new Date(fetchedAt),
            ),
          })}
        </p>
      ) : null}
      {plugins.length === 0 ? (
        <p className="text-text-muted">{t("settings.catalog.empty")}</p>
      ) : (
        <ul className="flex max-w-2xl flex-col gap-grid">
          {plugins.map((plugin) => (
            <li key={plugin.name} className="flex flex-col gap-1 border-hairline p-3">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-medium">{plugin.name}</span>
                <span className="text-sm text-text-muted">{plugin.version}</span>
                {plugin.verified ? <span className="text-sm text-good">{t("settings.catalog.verified")}</span> : null}
                {plugin.installed ? (
                  <span className="text-sm text-text-muted">
                    {t("settings.catalog.installed", { version: plugin.installed })}
                  </span>
                ) : null}
              </div>
              {plugin.description ? <p className="text-sm">{plugin.description}</p> : null}
              {plugin.verified ? null : <p className="text-sm text-bad">{t("settings.catalog.unverified")}</p>}
              {rowAction(plugin) ? (
                <div>
                  <button type="button" className={ACTION} onClick={() => dispatch(openRow(plugin))}>
                    {t(rowAction(plugin) === "upgrade" ? "settings.install.upgrade" : "settings.install.install")}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The dialog a typed package name opens, or null for an empty field. Unlisted packages count as unverified. */
export function openByName(value: unknown): InstallAction | null {
  const name = typeof value === "string" ? value.trim() : "";
  return name ? { type: "open", name, verified: false } : null;
}

type ByNameEvent = Pick<FormEvent<HTMLFormElement>, "preventDefault"> & {
  currentTarget: { elements: { namedItem(name: string): unknown } };
};

/** The name form's submit handler: it opens the dialog for the typed name. */
export const submitByName = (dispatch: (action: InstallAction) => void) => (event: ByNameEvent) => {
  event.preventDefault();
  const field = event.currentTarget.elements.namedItem("package") as { value?: unknown } | null;
  const action = openByName(field?.value);
  if (action) dispatch(action);
};

/** Runs the request the dialog's phase waits on and dispatches its answer; the returned function drops a late one. */
export function followInstall(
  state: InstallState,
  dispatch: (action: InstallAction) => void,
  fetch: (url: string, init?: RequestInit) => Promise<Response> = browserFetch,
): () => void {
  let live = true;
  installStep(state, fetch)?.then((action) => live && dispatch(action));
  return () => {
    live = false;
  };
}

/** Install a package the catalog does not list, by name: it opens the same dialog. */
export function InstallByName({ dispatch }: { dispatch: (action: InstallAction) => void }) {
  const { t } = useTranslation();
  const submit = submitByName(dispatch);
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1">
        <span className="text-sm text-text-muted">{t("settings.install.byName")}</span>
        <input name="package" required autoComplete="off" spellCheck={false} className={CONTROL} />
      </label>
      <button type="submit" className={ACTION}>
        {t("settings.install.check")}
      </button>
    </form>
  );
}

const reload = () => globalThis.location.reload();

export function PluginCatalog() {
  const [state, setState] = useState<CatalogState>({ phase: "loading" });
  const [install, dispatch] = useReducer(installReducer, { phase: "idle" });
  useEffect(() => startCatalog(browserFetch, setState), []);
  useEffect(() => followInstall(install, dispatch), [install]);
  return (
    <>
      <PluginCatalogView state={state} dispatch={dispatch} />
      <InstallByName dispatch={dispatch} />
      <InstallDialogView state={install} dispatch={dispatch} onReload={reload} />
    </>
  );
}
