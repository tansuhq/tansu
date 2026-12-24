import { useEffect, useReducer } from "react";
import { useTranslation } from "react-i18next";
import type { CatalogInstance } from "../catalog.ts";
import {
  BACKUP_FREQUENCIES,
  type BackupCopy,
  type BackupsEvents,
  type BackupsState,
  backupHref,
  backupsEvents,
  backupsHandlers,
  backupsReducer,
  formatSize,
  startBackups,
} from "./backups.ts";
import {
  EXPORT_HREF,
  IMPORT_START,
  type ImportEvents,
  type ImportState,
  importEvents,
  importHandlers,
  importReducer,
} from "./data-import.ts";
import { formatWhen } from "./jobs.ts";
import {
  canRestore,
  DATABASE_HREF,
  RESTORE_START,
  type RestoreEvents,
  type RestoreState,
  restoreEvents,
  restoreHandlers,
  restoreReducer,
} from "./restore.ts";

const CONTROL = "h-control border-hairline bg-surface px-2 text-base text-text";
const BUTTON =
  "h-control border-hairline px-3 text-text pressable hover:bg-surface-sunken active:opacity-80 disabled:opacity-50";
const PRIMARY =
  "h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50";

/** How the copies in the second folder went, or that there is no second folder. */
function CopyLine({
  copy,
  manualOnly,
  when,
}: {
  copy: BackupCopy | null;
  /** Scheduled backups are off, so only those taken by hand are copied. */
  manualOnly: boolean;
  when: (at: string) => string;
}) {
  const { t } = useTranslation();
  if (!copy) return <p className="max-w-xl text-text-muted">{t("settings.backups.copy.off")}</p>;
  const { copiedAt, failed, running } = copy;
  return (
    <>
      <p className="max-w-xl text-text-muted">
        {copiedAt ? t("settings.backups.copy.done", { at: when(copiedAt) }) : t("settings.backups.copy.none")}
        {running ? ` ${t("settings.backups.copy.running")}` : null}
        {manualOnly ? ` ${t("settings.backups.copy.manualOnly")}` : null}
      </p>
      {failed ? (
        <p role="alert" className="max-w-xl text-sm text-bad">
          {t("settings.backups.copy.failed", { at: when(failed.at) })}{" "}
          {t(`settings.backups.copy.reasons.${failed.reason}`)}
        </p>
      ) : null}
    </>
  );
}

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

/** Settings → Backups, as data in and events out. */
export function BackupsView({
  state,
  events,
  instance,
}: {
  state: BackupsState;
  events: BackupsEvents;
  instance: CatalogInstance;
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
  const on = backupsHandlers(events);
  const fields = state.fields ?? {};
  return (
    <>
      <p className="max-w-xl text-text-muted">{t("settings.backups.intro")}</p>
      <form noValidate onSubmit={on.save} className="flex flex-wrap items-end gap-grid">
        <label className="flex flex-col gap-1">
          <span className="text-sm text-text-muted">{t("settings.backups.every")}</span>
          <select
            name="backup-every"
            value={state.draft.every}
            onChange={on.every}
            disabled={state.busy}
            aria-invalid={fields.every ? true : undefined}
            className={CONTROL}
          >
            {BACKUP_FREQUENCIES.map((every) => (
              <option key={every} value={every}>
                {t(`settings.backups.frequency.${every}`)}
              </option>
            ))}
          </select>
        </label>
        {state.draft.every === "off" ? null : (
          <>
            <label className="flex flex-col gap-1">
              <span className="text-sm text-text-muted">{t("settings.backups.time")}</span>
              <input
                type="time"
                name="backup-time"
                value={state.draft.time}
                onChange={on.time}
                disabled={state.busy}
                aria-invalid={fields.time ? true : undefined}
                className={CONTROL}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-sm text-text-muted">{t("settings.backups.keep")}</span>
              <input
                type="number"
                name="backup-keep"
                min={1}
                max={365}
                value={state.draft.keep}
                onChange={on.keep}
                disabled={state.busy}
                aria-invalid={fields.keep ? true : undefined}
                className={`${CONTROL} w-24`}
              />
            </label>
          </>
        )}
        <button type="submit" disabled={state.busy} className={PRIMARY}>
          {t("settings.backups.save")}
        </button>
        <button type="button" disabled={state.busy} onClick={events.onTake} className={BUTTON}>
          {t("settings.backups.take")}
        </button>
      </form>
      <p className="text-sm text-text-muted">
        {state.schedule.every === "off"
          ? t("settings.backups.off")
          : t("settings.backups.schedule", {
              when: t(`settings.backups.when.${state.schedule.every}`, { time: state.schedule.time }),
              zone: instance.timeZone,
              count: state.schedule.keep,
            })}
      </p>
      {state.code ? (
        <p role="alert" className="text-sm text-bad">
          {t(`settings.backups.errors.${state.code}`, { defaultValue: t("auth.failed") })}
        </p>
      ) : null}
      {state.done ? (
        <p role="status" className="text-sm text-text-muted">
          {t(`settings.backups.${state.done}`)}
        </p>
      ) : null}
      <CopyLine
        copy={state.copy}
        manualOnly={state.schedule.every === "off"}
        when={(at) => formatWhen(at, instance.numberLocale, instance.timeZone)}
      />
      <h3 className="text-base">{t("settings.backups.list")}</h3>
      {state.backups.length === 0 ? (
        <p className="text-text-muted">{t("settings.backups.none")}</p>
      ) : (
        <div className="relative max-w-2xl overflow-x-auto">
          <table className="w-full text-left">
            <thead className="text-sm text-text-muted">
              <tr>
                <th className="py-1 font-normal">{t("settings.backups.at")}</th>
                <th className="py-1 font-normal">{t("settings.backups.kindLabel")}</th>
                <th className="py-1 text-right font-normal">{t("settings.backups.size")}</th>
                <th className="py-1">
                  <span className="sr-only">{t("settings.backups.download")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {state.backups.map((backup) => (
                <tr key={backup.name} className="border-hairline border-t">
                  <td className="py-1">{formatWhen(backup.at, instance.numberLocale, instance.timeZone)}</td>
                  <td className="py-1">{t(`settings.backups.kind.${backup.kind}`)}</td>
                  <td className="py-1 text-right tabular-nums">{formatSize(backup.bytes, i18n.language)}</td>
                  <td className="py-1 text-right">
                    <a href={backupHref(backup.name)} download={backup.name} className="underline">
                      {t("settings.backups.download")}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

const DANGER =
  "h-control border border-bad px-4 text-bad pressable hover:opacity-90 active:opacity-80 disabled:opacity-50";

/** Download the database, or replace it with an uploaded one, as data in and events out. */
export function RestoreView({ state, events }: { state: RestoreState; events: RestoreEvents }) {
  const { t } = useTranslation();
  const on = restoreHandlers(events);
  return (
    <>
      <h3 className="text-base">{t("settings.restore.title")}</h3>
      <p className="max-w-xl text-text-muted">{t("settings.restore.download")}</p>
      <p>
        <a href={DATABASE_HREF} download className="underline">
          {t("settings.restore.downloadLink")}
        </a>
      </p>
      {state.done ? (
        <p role="status" className="max-w-xl">
          {t("settings.restore.done", { backup: state.done.backup })}
        </p>
      ) : (
        <form noValidate onSubmit={on.submit} className="flex max-w-xl flex-col items-start gap-grid">
          <p className="text-text-muted">{t("settings.restore.intro")}</p>
          <label className="flex w-full min-w-0 flex-col gap-1">
            <span className="text-sm text-text-muted">{t("settings.restore.file")}</span>
            <input
              type="file"
              className="w-full"
              name="restore-file"
              accept=".sqlite,.db,application/vnd.sqlite3"
              onChange={on.pick}
              disabled={state.busy}
            />
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              name="restore-confirm"
              checked={state.confirmed}
              onChange={on.confirm}
              disabled={state.busy || !state.file}
            />
            <span>{t("settings.restore.confirm")}</span>
          </label>
          <button type="submit" disabled={!canRestore(state)} className={DANGER}>
            {t(state.busy ? "settings.restore.sending" : "settings.restore.submit")}
          </button>
          {state.code ? (
            <p role="alert" className="text-sm text-bad">
              {t(`settings.restore.errors.${state.code}`, { defaultValue: t("auth.failed") })}
            </p>
          ) : null}
        </form>
      )}
    </>
  );
}

/** The export zip, and one plugin's export back through its import, as data in and events out. */
export function ExportView({ state, events }: { state: ImportState; events: ImportEvents }) {
  const { t } = useTranslation();
  const on = importHandlers(events);
  return (
    <>
      <h3 className="text-base">{t("settings.export.title")}</h3>
      <p className="max-w-xl text-text-muted">{t("settings.export.intro")}</p>
      <p>
        <a href={EXPORT_HREF} download className="underline">
          {t("settings.export.download")}
        </a>
      </p>
      <form noValidate onSubmit={on.submit} className="flex max-w-xl flex-col items-start gap-grid">
        <p className="text-text-muted">{t("settings.export.importIntro")}</p>
        <label className="flex w-full min-w-0 flex-col gap-1">
          <span className="text-sm text-text-muted">{t("settings.export.file")}</span>
          <input
            type="file"
            className="w-full"
            name="import-file"
            accept=".json,application/json"
            onChange={on.pick}
            disabled={state.busy}
          />
        </label>
        <button type="submit" disabled={!state.file || state.busy} className={BUTTON}>
          {t(state.busy ? "settings.export.sending" : "settings.export.submit")}
        </button>
        {state.done ? (
          <p role="status" className="text-sm text-text-muted">
            {t("settings.export.done", { plugin: state.done.plugin, ...state.done.result })}
          </p>
        ) : null}
        {state.code ? (
          <p role="alert" className="text-sm text-bad">
            {t(`settings.export.errors.${state.code}`, { defaultValue: t("auth.failed") })}
          </p>
        ) : null}
      </form>
    </>
  );
}

/** Loads the backups and wires the section. */
export function BackupsSection({ instance }: { instance: CatalogInstance }) {
  const [state, dispatch] = useReducer(backupsReducer, { phase: "loading" });
  const [restore, dispatchRestore] = useReducer(restoreReducer, RESTORE_START);
  const [imported, dispatchImport] = useReducer(importReducer, IMPORT_START);
  useEffect(() => startBackups(browserFetch, dispatch), []);
  return (
    <>
      <BackupsView state={state} events={backupsEvents(state, dispatch, browserFetch)} instance={instance} />
      <ExportView state={imported} events={importEvents(imported, dispatchImport, browserFetch)} />
      <RestoreView state={restore} events={restoreEvents(restore, dispatchRestore, browserFetch)} />
    </>
  );
}
