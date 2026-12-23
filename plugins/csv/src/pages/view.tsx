import type { DatasetId } from "@tansuhq/sdk/tabular";
import { notationOf } from "@tansuhq/sdk/tabular";
import { formatValue } from "@tansuhq/ui";
import { Choice, CONTROL, Labelled, MappingEditor, MappingPreview, unmapped } from "@tansuhq/ui/mapping";
import type { Translate } from "@tansuhq/ui/page";
import type { ReactNode } from "react";
import type { Setup } from "../routes.ts";
import type { Source } from "../sources.ts";
import { type Draft, mapDraft, readsAnew, withSource } from "./draft.ts";
import type { Asked, Importer, Outcome, Progress, State } from "./importer.ts";

// What the page shows, from what it is given: the state is importer.ts's.

const CARD = "flex flex-col gap-grid border-token bg-surface p-card";
const TITLE = "text-sm text-text-muted";
const PRIMARY =
  "h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50";
const SECONDARY =
  "h-control border-hairline bg-surface px-4 text-text pressable hover:bg-surface-sunken active:opacity-80 disabled:opacity-50";

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={CARD}>
      <h2 className={TITLE}>{title}</h2>
      {children}
    </section>
  );
}

export function FilePicker({ t, busy, onFile }: { t: Translate; busy: boolean; onFile(file: File): void }) {
  return (
    <Labelled label={t("csv:page.file")} help={t("csv:page.fileHelp")}>
      {(id) => (
        <input
          id={id}
          type="file"
          accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
          disabled={busy}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) onFile(file);
            // Emptied, so that choosing the same file again is a change.
            event.currentTarget.value = "";
          }}
          className={`${CONTROL} py-2`}
        />
      )}
    </Labelled>
  );
}

export function DraftEditor(props: {
  draft: Draft;
  setup: Setup;
  sources: readonly Source[];
  language: string;
  progress: Progress | null;
  t: Translate;
  onChange(draft: Draft): void;
  onImport(): void;
}) {
  const { draft, setup, sources, language, progress, t, onChange, onImport } = props;
  const { mapping, source, table, name } = draft;
  const usable = sources.filter(({ mapping: { dataset } }) => setup.datasets.includes(dataset));
  const datasets: readonly DatasetId[] = source ? [mapping.dataset] : setup.datasets;
  const ready = unmapped(mapping).length === 0;
  const mapped = mapDraft(draft, setup);
  const count = mapped.rows.length;
  return (
    <>
      <Card title={t("csv:page.reading", { file: draft.fileName })}>
        <div className="grid gap-grid sm:grid-cols-2">
          {usable.length > 0 ? (
            <Choice
              label={t("csv:page.into")}
              help={t("csv:page.intoHelp")}
              value={source ? String(source.id) : ""}
              options={[
                { value: "", label: t("csv:page.new") },
                ...usable.map((each) => ({ value: String(each.id), label: each.name })),
              ]}
              onChange={(id) =>
                onChange(withSource(draft, usable.find((each) => String(each.id) === id) ?? null, setup))
              }
            />
          ) : null}
          {source ? null : (
            <Labelled label={t("csv:page.name")} help={t("csv:page.nameHelp")}>
              {(id) => (
                <input
                  id={id}
                  type="text"
                  maxLength={100}
                  value={name}
                  onChange={(event) => onChange({ ...draft, name: event.currentTarget.value })}
                  className={CONTROL}
                />
              )}
            </Labelled>
          )}
        </div>
        <MappingEditor
          {...{ table, mapping, datasets, t }}
          usual={notationOf(setup.numberLocale)}
          onChange={(next) => onChange({ ...draft, mapping: next })}
        />
        {readsAnew(draft) ? (
          <p role="alert" className="text-sm text-bad">
            {t("csv:page.readsAnew")}
          </p>
        ) : null}
      </Card>
      {ready ? (
        <Card title={t("csv:page.preview", { currency: setup.currency })}>
          <MappingPreview dataset={mapping.dataset} mapped={mapped} format={{ ...setup, language }} t={t} />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={PRIMARY}
              disabled={progress !== null || count === 0 || (!source && name.trim() === "")}
              onClick={onImport}
            >
              {t("csv:page.import", { count: String(count) })}
            </button>
            {progress ? (
              <p role="status" className="text-sm">
                {t("csv:page.sending", { sent: String(progress.sent), total: String(progress.total) })}
              </p>
            ) : null}
          </div>
        </Card>
      ) : null}
    </>
  );
}

const REJECTED = 10;

export function Result({ outcome, t }: { outcome: Outcome; t: Translate }) {
  const counts = (key: string, values: Record<string, number>) =>
    t(key, Object.fromEntries(Object.entries(values).map(([name, value]) => [name, String(value)])));
  switch (outcome.kind) {
    case "refused":
      return (
        <p role="alert" className="text-bad">
          {t(outcome.key)}
        </p>
      );
    case "undone":
      return <p role="status">{counts("csv:result.undone", { deleted: outcome.deleted })}</p>;
    case "released": {
      const { released, dropped } = outcome;
      return (
        <p role="status">
          {counts("csv:result.released", { released })}
          {dropped > 0 ? ` ${counts("csv:result.dropped", { dropped })}` : ""}
        </p>
      );
    }
    case "written": {
      const { inserted, updated, unchanged, rejected } = outcome;
      return (
        <div role="status" className="flex flex-col gap-1">
          <p>{counts("csv:result.written", { inserted, updated, unchanged })}</p>
          {rejected.length > 0 ? (
            <ul className="list-disc ps-5 text-sm text-bad">
              {rejected.slice(0, REJECTED).map(({ line, reason }) => (
                <li key={line}>{t("csv:result.rejected", { line: String(line), reason: t(reason) })}</li>
              ))}
              {rejected.length > REJECTED ? (
                <li>{t("mapping:more", { count: String(rejected.length - REJECTED) })}</li>
              ) : null}
            </ul>
          ) : null}
        </div>
      );
    }
  }
}

export function PastImports(props: {
  sources: readonly Source[];
  setup: Setup;
  language: string;
  asked: Asked | null;
  busy: boolean;
  t: Translate;
  onAsk(asked: Asked | null): void;
  onConfirm(asked: Asked): void;
}) {
  const { sources, setup, language, asked, busy, t, onAsk, onConfirm } = props;
  if (sources.length === 0) return <p className="text-sm">{t("csv:page.none")}</p>;
  return (
    <ul className="flex flex-col gap-grid">
      {sources.map(({ id, name, mapping, fileName, importedAt, rowCount }) => (
        <li key={id} className="flex flex-col gap-2">
          <p className="font-bold">{name}</p>
          <p className="text-sm text-text-muted">
            {t("csv:page.last", {
              dataset: t(`mapping:datasets.${mapping.dataset}`),
              rows: String(rowCount),
              file: fileName,
              date: formatValue("date", importedAt.slice(0, 10), { ...setup, language }),
            })}
          </p>
          {asked?.id === id ? (
            <div role="alert" className="flex flex-col gap-2">
              <p className="text-sm">{t(`csv:confirm.${asked.what}`)}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={PRIMARY} disabled={busy} onClick={() => onConfirm(asked)}>
                  {t(`csv:actions.${asked.what}`)}
                </button>
                <button type="button" className={SECONDARY} disabled={busy} onClick={() => onAsk(null)}>
                  {t("csv:actions.cancel")}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {(["release", "undo"] as const).map((what) => (
                <button
                  key={what}
                  type="button"
                  className={SECONDARY}
                  disabled={busy}
                  onClick={() => onAsk({ id, what })}
                >
                  {t(`csv:actions.${what}`)}
                </button>
              ))}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The whole page; empty until its words and the plugin's first answer are here. */
export function Page(props: { state: State; importer: Importer; language: string; t: Translate | null }) {
  const { state, importer, language, t } = props;
  const { setup, sources, draft, outcome, asked, progress, busy } = state;
  const result = outcome && t ? <Result outcome={outcome} t={t} /> : null;
  if (!t || !setup) return result ?? <div aria-busy="true" />;
  return (
    <div className="flex flex-col gap-grid">
      <Card title={t("csv:page.title")}>
        {setup.datasets.length === 0 ? (
          <p role="alert">{t("csv:page.noPlugins")}</p>
        ) : (
          <>
            <p className="text-sm">{t("csv:page.intro")}</p>
            <FilePicker t={t} busy={busy} onFile={importer.open} />
          </>
        )}
        {result}
      </Card>
      {draft ? (
        <DraftEditor
          {...{ draft, setup, sources, language, progress, t }}
          onChange={importer.change}
          onImport={importer.send}
        />
      ) : null}
      <Card title={t("csv:page.past")}>
        <PastImports
          {...{ sources, setup, language, asked, busy, t }}
          onAsk={importer.ask}
          onConfirm={importer.confirm}
        />
      </Card>
    </div>
  );
}
