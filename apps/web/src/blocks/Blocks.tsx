import { type ChartColours, chartOption, formatValue } from "@tansuhq/ui";
import {
  type BlockSpec,
  type ChartData,
  type ChartSpec,
  chartDataSchema,
  dataUrl,
  type FormSpec,
  type KpiData,
  KpiDataSchema,
  type KpiSpec,
  type PageSpec,
  rowForm,
  type Sort,
  TableDataSchema,
  type TableSpec,
} from "@tansuhq/ui/spec";
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { chartEmpty, missingSeries, modeOf, themeColours, watchMode } from "./chart.ts";
import { FiltersContext, FormatContext, useScope } from "./context.ts";
import { type BlockView, blockView, startLoad } from "./data.ts";
import { FormBlock } from "./Form.tsx";
import { GRID, spanClass } from "./grid.ts";
import { DELTA_CLASS, kpiDelta } from "./kpi.ts";
import { safeUrl, useGeneration, useOutcome } from "./load.ts";
import {
  ariaSort,
  cellText,
  type Later,
  nextSort,
  pageArrived,
  type Row,
  rowAction,
  tableState,
  tableUrl,
} from "./table.ts";

/** A block's card: its title, then the content or the state that stands in for it. */
export function BlockFrame<T>({
  title,
  view,
  empty,
  children,
}: {
  title: string;
  view: BlockView<T>;
  empty?: string | undefined;
  children: (data: T) => ReactNode;
}) {
  const { t } = useTranslation();
  let body: ReactNode;
  switch (view.state) {
    case "loading":
      body = <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
      break;
    case "error":
      body = <p className="text-sm text-bad">{t("blocks.error")}</p>;
      break;
    case "unavailable":
      body = <p className="text-sm text-text-muted">{t(view.key)}</p>;
      break;
    case "empty":
      body = <p className="text-sm text-text-muted">{t(empty ?? "blocks.empty")}</p>;
      break;
    default:
      body = children(view.data);
  }
  return (
    <section className="flex h-full flex-col gap-2 border-token bg-surface p-card">
      <h2 className="text-sm text-text-muted">{t(title)}</h2>
      {body}
    </section>
  );
}

export function KpiView({ spec, view }: { spec: KpiSpec; view: BlockView<KpiData> }) {
  const { t } = useTranslation();
  const format = useContext(FormatContext);
  const options = { ...format, ...(spec.decimals === undefined ? {} : { decimals: spec.decimals }) };
  return (
    <BlockFrame title={spec.title} view={view} empty={spec.empty}>
      {(data) => {
        const delta = kpiDelta(spec, data, options);
        return (
          <>
            <p className="font-display text-3xl tabular">{formatValue(spec.format, data.value, options)}</p>
            {delta || spec.caption ? (
              <p className="text-sm">
                {delta ? <span className={`tabular ${DELTA_CLASS[delta.role]}`}>{delta.text}</span> : null}
                {delta && spec.caption ? " " : null}
                {spec.caption ? <span className="text-text-muted">{t(spec.caption)}</span> : null}
              </p>
            ) : null}
          </>
        );
      }}
    </BlockFrame>
  );
}

const kpiEmpty = (data: KpiData) => data.value === null;

function KpiBlock({ plugin, spec }: { plugin: string; spec: KpiSpec }) {
  const filters = useContext(FiltersContext);
  const outcome = useOutcome(safeUrl(() => dataUrl(plugin, spec.data, filters)));
  return <KpiView spec={spec} view={blockView(outcome, KpiDataSchema, kpiEmpty)} />;
}

const CELL = "py-1 pe-3 last:pe-0";
const ALIGN = { start: "text-start", end: "text-end" } as const;
const ROW_ACTION = "text-sm text-text underline hover:text-text-muted active:opacity-80";
const LINK = "h-control text-sm text-text underline hover:text-text-muted active:opacity-80 disabled:opacity-50";

export type MoreRows = { loading: boolean; failed: boolean; onMore: () => void };

export function TableView({
  spec,
  view,
  sort,
  onSort,
  more,
  onEdit,
  onRemove,
}: {
  spec: TableSpec;
  view: BlockView<Row[]>;
  sort: Sort | null;
  onSort: (field: string) => void;
  more?: MoreRows | undefined;
  /** Opens the row's edit form; without it, no row is editable. */
  onEdit?: ((row: Row) => void) | undefined;
  /** The same for the form that deletes it. */
  onRemove?: ((row: Row) => void) | undefined;
}) {
  const { t } = useTranslation();
  const format = useContext(FormatContext);
  const actionsOf = (rows: readonly Row[]) => rows.map((row) => rowAction(row, Boolean(onEdit ?? onRemove)));
  const buttons = [
    { label: "blocks.table.edit", open: onEdit },
    { label: "blocks.table.remove", open: onRemove },
  ];
  return (
    <BlockFrame title={spec.title} view={view} empty={spec.empty}>
      {(rows) => {
        const actions = actionsOf(rows);
        const withActions = actions.some((action) => action !== null);
        return (
          <>
            {/* Positioned, so that the hidden header scrolls with the table instead of widening the page. */}
            <div className="relative overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-text-muted">
                    {spec.columns.map((column) => {
                      const order = ariaSort(sort, column.field);
                      return (
                        <th
                          key={column.field}
                          scope="col"
                          aria-sort={order}
                          className={`${CELL} font-normal ${ALIGN[column.align ?? "start"]}`}
                        >
                          {column.sortable ? (
                            <button
                              type="button"
                              onClick={() => onSort(column.field)}
                              className="underline-offset-2 hover:text-text hover:underline"
                            >
                              {t(column.label)}
                              {order ? <span aria-hidden="true">{order === "ascending" ? " ↑" : " ↓"}</span> : null}
                            </button>
                          ) : (
                            t(column.label)
                          )}
                        </th>
                      );
                    })}
                    {withActions ? (
                      <th scope="col" className={`${CELL} font-normal`}>
                        <span className="sr-only">{t("blocks.table.actions")}</span>
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => {
                    const action = actions[index] ?? null;
                    return (
                      <tr key={`${typeof row.id}:${row.id}`} className="border-t-hairline">
                        {spec.columns.map((column) => (
                          <td
                            key={column.field}
                            className={`${CELL} ${ALIGN[column.align ?? "start"]}${column.format ? " tabular" : ""}`}
                          >
                            {cellText(column, row[column.field], format, t)}
                          </td>
                        ))}
                        {withActions ? (
                          <td className={`${CELL} text-end`}>
                            {action?.kind === "own" ? (
                              <span className="inline-flex gap-3">
                                {buttons.map(({ label, open }) =>
                                  open ? (
                                    <button key={label} type="button" onClick={() => open(row)} className={ROW_ACTION}>
                                      {t(label)}
                                    </button>
                                  ) : null,
                                )}
                              </span>
                            ) : action?.kind === "source" ? (
                              <a href={action.href} target="_blank" rel="noopener noreferrer" className={ROW_ACTION}>
                                {t("blocks.table.source")}
                              </a>
                            ) : null}
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {more ? (
              <div className="flex items-center gap-2">
                <button type="button" disabled={more.loading} onClick={more.onMore} className={LINK}>
                  {t("blocks.loadMore")}
                </button>
                {more.failed ? <p className="text-sm text-bad">{t("blocks.error")}</p> : null}
              </div>
            ) : null}
          </>
        );
      }}
    </BlockFrame>
  );
}

/** A row's form over the page; Escape or the close button leaves it. */
export function RowDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Focus moves into the dialog, and Escape leaves it from anywhere on the page.
    const dialog = box.current;
    (dialog?.querySelector<HTMLElement>("input, select, textarea") ?? dialog?.querySelector("button"))?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      ref={box}
      role="dialog"
      aria-modal="true"
      aria-label={t(title)}
      className="fixed inset-0 z-10 flex items-center justify-center bg-background/80 p-grid"
    >
      <div className="flex max-h-full w-full max-w-xl flex-col gap-2 overflow-y-auto border-hairline bg-surface-raised p-4">
        <div className="flex justify-end">
          <button type="button" onClick={onClose} className={ROW_ACTION}>
            {t("blocks.form.cancel")}
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** What a delete is about to take away: the row as the table shows it. */
export function RowToRemove({ spec, row }: { spec: Pick<TableSpec, "columns">; row: Row }) {
  const { t } = useTranslation();
  const format = useContext(FormatContext);
  return (
    <>
      <p>
        {spec.columns
          .map((column) => `${t(column.label)}: ${cellText(column, row[column.field], format, t)}`)
          .join(" · ")}
      </p>
      <p className="text-sm text-text-muted">{t("blocks.form.confirmDelete")}</p>
    </>
  );
}

function TableBlock({ plugin, spec }: { plugin: string; spec: TableSpec }) {
  const scope = useScope();
  const filters = useContext(FiltersContext);
  const { language } = useContext(FormatContext);
  const collator = useMemo(() => new Intl.Collator(language), [language]);
  const [sort, setSort] = useState<Sort | null>(spec.sort ?? null);
  const [later, setLater] = useState<Later | null>(null);
  const generation = useGeneration(scope);
  const url = safeUrl(() => tableUrl(plugin, spec, spec.paging === "cursor" ? sort : null, null, filters));
  const first = blockView(useOutcome(url), TableDataSchema, (data) => data.rows.length === 0);
  // Later pages belong to one first page, loaded once: a refresh starts again from the first.
  const from = url && `${generation} ${url}`;
  const { view, more } = tableState(spec, from, first, later, sort, collator);
  const onMore = () => {
    const next = more && safeUrl(() => tableUrl(plugin, spec, sort, more.cursor, filters));
    if (!more || !from || !next) return;
    setLater({ from, rows: more.rows, cursor: more.cursor, loading: true, failed: false });
    startLoad(scope, next, (outcome) =>
      setLater((previous) => (previous?.from === from ? pageArrived(previous, outcome) : previous)),
    );
  };
  const [edit, remove] = [rowForm(spec, "edit"), rowForm(spec, "remove")];
  const [open, setOpen] = useState<{ row: Row; form: FormSpec } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const opens = (form: FormSpec | null) => (form ? (row: Row) => setOpen({ row, form }) : undefined);
  return (
    <>
      <TableView
        spec={spec}
        view={view}
        sort={sort}
        onSort={(field) => setSort(nextSort(sort, field))}
        more={more ? { loading: more.loading, failed: more.failed, onMore } : undefined}
        onEdit={opens(edit)}
        onRemove={opens(remove)}
      />
      {open ? (
        <RowDialog title={open.form.title} onClose={close}>
          {open.form === remove ? <RowToRemove spec={spec} row={open.row} /> : null}
          <FormBlock plugin={plugin} spec={open.form} row={open.row} onClose={close} confirmed={open.form === remove} />
        </RowDialog>
      ) : null}
    </>
  );
}

// ECharts is most of the shell's weight: it loads with the first chart, not with the shell.
const Chart = lazy(() => import("@tansuhq/ui/chart").then((module) => ({ default: module.Chart })));
const SKELETON = <div aria-busy="true" className="h-64 w-full animate-pulse bg-surface-sunken" />;

export function ChartView({
  spec,
  view,
  colours,
}: {
  spec: ChartSpec;
  view: BlockView<ChartData>;
  colours: ChartColours;
}) {
  const { t } = useTranslation();
  const format = useContext(FormatContext);
  const data = view.state === "ready" ? view.data : null;
  // Built once per data, theme and language: a new option redraws the chart.
  const option = useMemo(
    () =>
      data &&
      chartOption(spec.chart, data, colours, format, {
        series: (key) => t(key),
        trend: (series) => t("blocks.chart.trend", { series }),
      }),
    [spec.chart, data, colours, format, t],
  );
  return (
    <BlockFrame title={spec.title} view={view} empty={spec.empty}>
      {() =>
        option ? (
          <Suspense fallback={SKELETON}>
            <Chart option={option} label={t(spec.title)} />
          </Suspense>
        ) : null
      }
    </BlockFrame>
  );
}

const documentRoot = () => (typeof document === "undefined" ? null : document.documentElement);

function ChartBlock({ plugin, spec }: { plugin: string; spec: ChartSpec }) {
  const filters = useContext(FiltersContext);
  const view = blockView(
    useOutcome(safeUrl(() => dataUrl(plugin, spec.data, filters))),
    chartDataSchema(spec.chart.kind),
    (data) => chartEmpty(spec.chart.kind, data),
  );
  const mode = useSyncExternalStore(
    (listener) => watchMode(documentRoot(), listener),
    () => modeOf(documentRoot()),
    () => "",
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the mode is when the theme's colours change.
  const colours = useMemo(
    () =>
      themeColours(documentRoot(), (property) => getComputedStyle(document.documentElement).getPropertyValue(property)),
    [mode],
  );
  const missing = view.state === "ready" ? missingSeries(spec, view.data).join(", ") : "";
  useEffect(() => {
    if (missing) console.error(`tansu: ${plugin} ${spec.data.path}: no data for the series ${missing}`);
  }, [missing, plugin, spec.data.path]);
  return <ChartView spec={spec} view={view} colours={colours} />;
}

/** Any block of spec v1. */
export function Block({ plugin, spec }: { plugin: string; spec: BlockSpec }) {
  switch (spec.type) {
    case "kpi":
      return <KpiBlock plugin={plugin} spec={spec} />;
    case "chart":
      return <ChartBlock plugin={plugin} spec={spec} />;
    case "table":
      return <TableBlock plugin={plugin} spec={spec} />;
    case "form":
      return <FormBlock plugin={plugin} spec={spec} />;
  }
}

/** A declarative page: its title, its filters when it has some, and a 12-column grid of blocks, inside the page's data scope. */
export function PageView({ plugin, spec, filters }: { plugin: string; spec: PageSpec; filters?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-grid">
      <h1 className="font-display text-2xl">{t(spec.title)}</h1>
      {filters}
      <div className={GRID}>
        {spec.blocks.map(({ block, span }, index) => (
          // Blocks have no id of their own; their position in the file is stable.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above.
          <div key={index} className={spanClass(span)}>
            <Block plugin={plugin} spec={block} />
          </div>
        ))}
      </div>
    </section>
  );
}
