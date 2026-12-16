import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type CatalogState, startCatalog } from "./plugin-catalog.ts";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

/** The registry's plugins, as data in: verified ones first, the others with a warning. */
export function PluginCatalogView({ state }: { state: CatalogState }) {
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
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function PluginCatalog() {
  const [state, setState] = useState<CatalogState>({ phase: "loading" });
  useEffect(() => startCatalog(browserFetch, setState), []);
  return <PluginCatalogView state={state} />;
}
