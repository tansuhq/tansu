import { useEffect, useReducer } from "react";
import { useTranslation } from "react-i18next";
import type { CatalogInstance } from "../catalog.ts";
import {
  cadenceText,
  formatWhen,
  type JobsState,
  jobsByPlugin,
  jobsReducer,
  lastRunStatus,
  startJobs,
} from "./jobs.ts";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);
const STATUS_CLASS = { running: "text-text", never: "text-text-muted", ok: "text-good", failed: "text-bad" } as const;

/** Every plugin's scheduled jobs, as data in. Times in the instance's locale and time zone. */
export function JobsView({ state, locale, timeZone }: { state: JobsState; locale: string; timeZone: string }) {
  const { t, i18n } = useTranslation();
  if (state.phase === "loading")
    return <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
  if (state.phase === "failed")
    return (
      <p role="alert" className="text-bad">
        {t("settings.jobs.failed")}
      </p>
    );
  if (state.jobs.length === 0) return <p className="text-text-muted">{t("settings.jobs.none")}</p>;
  const when = (iso: string) => formatWhen(iso, locale, timeZone);
  return (
    <div className="flex flex-col gap-grid">
      {jobsByPlugin(state.jobs).map(({ plugin, jobs }) => (
        <table key={plugin} className="w-full max-w-3xl text-start">
          <caption className="text-start font-medium">{plugin}</caption>
          <thead>
            <tr className="text-sm text-text-muted">
              <th className="py-1 text-start font-normal">{t("settings.jobs.name")}</th>
              <th className="py-1 text-start font-normal">{t("settings.jobs.runs")}</th>
              <th className="py-1 text-start font-normal">{t("settings.jobs.last")}</th>
              <th className="py-1 text-start font-normal">{t("settings.jobs.next")}</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((job) => {
              const cadence = cadenceText(job.cadence, i18n.language);
              const status = lastRunStatus(job);
              return (
                <tr key={job.name} className="border-t-hairline align-top">
                  <td className="py-1 font-mono text-sm">{job.name}</td>
                  <td className="py-1">{t(cadence.key, cadence.values)}</td>
                  <td className="py-1">
                    <span className={STATUS_CLASS[status]}>{t(`settings.jobs.status.${status}`)}</span>
                    {job.lastStartedAt ? <span className="text-text-muted"> · {when(job.lastStartedAt)}</span> : null}
                    {status === "failed" && job.lastError ? (
                      <p className="text-sm text-text-muted">{job.lastError}</p>
                    ) : null}
                  </td>
                  <td className="py-1">{when(job.nextRunAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ))}
    </div>
  );
}

/** Settings → Plugins → Scheduled jobs, for the admin. */
export function JobsPanel({ instance }: { instance: CatalogInstance }) {
  const { t } = useTranslation();
  const [state, dispatch] = useReducer(jobsReducer, { phase: "loading" });
  useEffect(() => startJobs(browserFetch, dispatch), []);
  return (
    <section className="flex flex-col gap-grid">
      <h3 className="text-base">{t("settings.jobs.title")}</h3>
      <JobsView state={state} locale={instance.numberLocale} timeZone={instance.timeZone} />
    </section>
  );
}
