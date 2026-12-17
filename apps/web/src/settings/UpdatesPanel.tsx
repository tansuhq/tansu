import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CatalogInstance } from "../catalog.ts";
import { formatWhen } from "./jobs.ts";
import { startUpdates, type UpdatesState, updateSummary } from "./updates.ts";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

/** This version and the last update check, as data in. */
export function UpdatesView({ state, instance }: { state: UpdatesState; instance: CatalogInstance }) {
  const { t } = useTranslation();
  if (state.phase === "loading")
    return <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
  if (state.phase === "failed")
    return (
      <p role="alert" className="text-bad">
        {t("auth.failed")}
      </p>
    );
  const { info } = state;
  const rows: [string, string][] = [["settings.updates.current", info.current]];
  if (info.latest) rows.push(["settings.updates.latest", info.latest]);
  if (info.checkedAt)
    rows.push(["settings.updates.checkedAt", formatWhen(info.checkedAt, instance.numberLocale, instance.timeZone)]);
  return (
    <>
      <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-grid gap-y-2">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-text-muted">{t(label)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className={info.status === "newer" ? "text-text" : "text-sm text-text-muted"}>
        {t(updateSummary(info), { latest: info.latest ?? "" })}
        {info.status === "newer" && info.notes ? (
          <>
            {" "}
            <a href={info.notes} target="_blank" rel="noreferrer" className="underline">
              {t("settings.updates.notes")}
            </a>
          </>
        ) : null}
      </p>
    </>
  );
}

/** Settings → Instance → Updates. */
export function UpdatesPanel({ instance }: { instance: CatalogInstance }) {
  const { t } = useTranslation();
  const [state, setState] = useState<UpdatesState>({ phase: "loading" });
  useEffect(() => startUpdates(browserFetch, setState), []);
  return (
    <>
      <h3 className="text-base">{t("settings.updates.title")}</h3>
      <UpdatesView state={state} instance={instance} />
    </>
  );
}
