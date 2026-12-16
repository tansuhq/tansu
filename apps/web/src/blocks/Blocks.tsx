import { formatValue } from "@tansuhq/ui";
import {
  type BlockSpec,
  dataUrl,
  type KpiData,
  KpiDataSchema,
  type KpiSpec,
  type PageSpec,
  type Sort,
  TableDataSchema,
  type TableSpec,
} from "@tansuhq/ui/spec";
import { type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FormatContext, useScope } from "./context.ts";
import { type BlockView, blockView, type Outcome, startLoad } from "./data.ts";
import { GRID, spanClass } from "./grid.ts";
import { DELTA_CLASS, kpiDelta } from "./kpi.ts";
import { ariaSort, cellText, type Later, nextSort, pageArrived, type Row, tableState, tableUrl } from "./table.ts";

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

/** The URL `build` makes, or null when it throws: the server validated the spec, so that shows the error state. */
function safeUrl(build: () => string): string | null {
  try {
    return build();
  } catch {
    return null;
  }
}

/** Loads a block's data from `url` through the page's scope and tracks the outcome. */
function useOutcome(url: string | null): Outcome {
  const scope = useScope();
  const [outcome, setOutcome] = useState<Outcome>({ status: "loading" });
  useEffect(() => {
    if (!url) return undefined;
    setOutcome({ status: "loading" });
    return startLoad(scope, url, setOutcome);
  }, [scope, url]);
  return url ? outcome : { status: "failed" };
}

function KpiBlock({ plugin, spec }: { plugin: string; spec: KpiSpec }) {
  const outcome = useOutcome(safeUrl(() => dataUrl(plugin, spec.data)));
  return <KpiView spec={spec} view={blockView(outcome, KpiDataSchema, kpiEmpty)} />;
}

const CELL = "py-1 pe-3 last:pe-0";
const ALIGN = { start: "text-start", end: "text-end" } as const;
const LINK = "h-control text-sm text-text underline hover:text-text-muted active:opacity-80 disabled:opacity-50";

export type MoreRows = { loading: boolean; failed: boolean; onMore: () => void };

export function TableView({
  spec,
  view,
  sort,
  onSort,
  more,
}: {
  spec: TableSpec;
  view: BlockView<Row[]>;
  sort: Sort | null;
  onSort: (field: string) => void;
  more?: MoreRows | undefined;
}) {
  const { t } = useTranslation();
  const format = useContext(FormatContext);
  return (
    <BlockFrame title={spec.title} view={view} empty={spec.empty}>
      {(rows) => (
        <>
          <div className="overflow-x-auto">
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
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${typeof row.id}:${row.id}`} className="border-t-hairline">
                    {spec.columns.map((column) => (
                      <td
                        key={column.field}
                        className={`${CELL} ${ALIGN[column.align ?? "start"]}${column.format ? " tabular" : ""}`}
                      >
                        {cellText(column, row[column.field], { ...format })}
                      </td>
                    ))}
                  </tr>
                ))}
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
      )}
    </BlockFrame>
  );
}

function TableBlock({ plugin, spec }: { plugin: string; spec: TableSpec }) {
  const scope = useScope();
  const { language } = useContext(FormatContext);
  const collator = useMemo(() => new Intl.Collator(language), [language]);
  const [sort, setSort] = useState<Sort | null>(spec.sort ?? null);
  const [later, setLater] = useState<Later | null>(null);
  const url = safeUrl(() => tableUrl(plugin, spec, spec.paging === "cursor" ? sort : null, null));
  const first = blockView(useOutcome(url), TableDataSchema, (data) => data.rows.length === 0);
  const { view, more } = tableState(spec, url, first, later, sort, collator);
  const onMore = () => {
    const next = more && safeUrl(() => tableUrl(plugin, spec, sort, more.cursor));
    if (!more || !url || !next) return;
    setLater({ from: url, rows: more.rows, cursor: more.cursor, loading: true, failed: false });
    startLoad(scope, next, (outcome) =>
      setLater((previous) => (previous?.from === url ? pageArrived(previous, outcome) : previous)),
    );
  };
  return (
    <TableView
      spec={spec}
      view={view}
      sort={sort}
      onSort={(field) => setSort(nextSort(sort, field))}
      more={more ? { loading: more.loading, failed: more.failed, onMore } : undefined}
    />
  );
}

/** Any block of spec v1; `chart` and `form` join in M2-15. */
export function Block({ plugin, spec }: { plugin: string; spec: BlockSpec }) {
  switch (spec.type) {
    case "kpi":
      return <KpiBlock plugin={plugin} spec={spec} />;
    case "table":
      return <TableBlock plugin={plugin} spec={spec} />;
  }
}

/** A declarative page: its title and a 12-column grid of blocks, inside the page's data scope. */
export function PageView({ plugin, spec }: { plugin: string; spec: PageSpec }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-grid">
      <h1 className="font-display text-2xl">{t(spec.title)}</h1>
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
