import { type FormatOptions, formatValue, MISSING } from "@tansuhq/ui";
import {
  dataUrl,
  type Sort,
  TABLE_PAGE_SIZE,
  type TableColumn,
  type TableData,
  TableDataSchema,
  type TableSpec,
} from "@tansuhq/ui/spec";
import type { BlockView, Outcome } from "./data.ts";

// The `table` block's logic (docs/ui/declarative-spec.md, table), apart from
// React. With `paging: "none"` the shell has every row and sorts them itself;
// with `paging: "cursor"` the server sorts and pages, and the shell asks for
// the next page with the cursor the last one gave.

export type Row = { id: string | number } & Record<string, unknown>;

/** The sort after the user picks `field`: the same column flips, another starts ascending. */
export function nextSort(current: Sort | null, field: string): Sort {
  if (current?.field === field) return { field, direction: current.direction === "asc" ? "desc" : "asc" };
  return { field, direction: "asc" };
}

const isMissing = (value: unknown) => value === null || value === undefined;

/**
 * Rows in `sort` order, a new array; equal rows keep their order. Missing
 * values go last whichever the direction, numbers compare as numbers, and
 * anything else as text through `collator`.
 */
export function sortRows(rows: readonly Row[], sort: Sort | null, collator: Intl.Collator): Row[] {
  if (!sort) return [...rows];
  const sign = sort.direction === "asc" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const x = a.row[sort.field];
      const y = b.row[sort.field];
      if (isMissing(x) || isMissing(y)) {
        if (isMissing(x) && isMissing(y)) return a.index - b.index;
        return isMissing(x) ? 1 : -1;
      }
      const order = typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y));
      return order === 0 ? a.index - b.index : sign * order;
    })
    .map(({ row }) => row);
}

/**
 * The URL of one page of a table. With cursor paging the shell's `limit`,
 * `cursor`, `sort` and `direction` win over params of the same name.
 */
export function tableUrl(
  plugin: string,
  spec: Pick<TableSpec, "data" | "paging">,
  sort: Sort | null,
  cursor: string | null,
  filters: Readonly<Record<string, string>> = {},
): string {
  if (spec.paging !== "cursor") return dataUrl(plugin, spec.data, filters);
  const params = { ...spec.data.params, limit: TABLE_PAGE_SIZE } as NonNullable<TableSpec["data"]["params"]>;
  delete params.cursor;
  delete params.sort;
  delete params.direction;
  if (cursor !== null) params.cursor = cursor;
  if (sort) {
    params.sort = sort.field;
    params.direction = sort.direction;
  }
  return dataUrl(plugin, { ...spec.data, params }, filters);
}

/** Rows of a later page after the ones already shown, skipping any id already there. */
export function appendRows(shown: readonly Row[], page: readonly Row[]): Row[] {
  const ids = new Set(shown.map((row) => row.id));
  return [...shown, ...page.filter((row) => !ids.has(row.id))];
}

/**
 * A cell as text: by the name the column gives the value, through its format
 * when it has one, else as the value itself. A value its format cannot read, or an object, shows as a
 * dash; data is never markup.
 */
export function cellText(
  column: TableColumn,
  value: unknown,
  options: FormatOptions,
  t: (key: string) => string,
): string {
  if (isMissing(value)) return MISSING;
  const named = column.values?.find((each) => each.value === value);
  if (named) return t(named.label);
  if (column.format) {
    try {
      const decimals = column.decimals === undefined ? {} : { decimals: column.decimals };
      return formatValue(column.format, value, { ...options, ...decimals });
    } catch {
      return MISSING;
    }
  }
  if (typeof value === "boolean") return t(value ? "blocks.table.yes" : "blocks.table.no");
  return typeof value === "string" || typeof value === "number" ? String(value) : MISSING;
}

/** `aria-sort` for a column header. */
export function ariaSort(sort: Sort | null, field: string): "ascending" | "descending" | undefined {
  if (sort?.field !== field) return undefined;
  return sort.direction === "asc" ? "ascending" : "descending";
}

/** Rows after the first page, kept for the first page they follow (`from`: its URL and the scope's refresh count). */
export type Later = { from: string; rows: Row[]; cursor: string | null; loading: boolean; failed: boolean };

export type TableState = {
  view: BlockView<Row[]>;
  /** Present when the server has more rows: where they start, and how the last ask went. */
  more?: { cursor: string; rows: Row[]; loading: boolean; failed: boolean };
};

/**
 * What a table shows: the first page's state, with the later pages that
 * belong to it (`later` from another first page is ignored), sorted here
 * when the shell has every row.
 */
export function tableState(
  spec: Pick<TableSpec, "paging">,
  from: string | null,
  first: BlockView<TableData>,
  later: Later | null,
  sort: Sort | null,
  collator: Intl.Collator,
): TableState {
  if (first.state !== "ready") return { view: first };
  if (spec.paging !== "cursor") return { view: { state: "ready", data: sortRows(first.data.rows, sort, collator) } };
  const own = from !== null && later?.from === from ? later : null;
  const rows = own?.rows ?? first.data.rows;
  const cursor = own ? own.cursor : (first.data.nextCursor ?? null);
  const view: BlockView<Row[]> = { state: "ready", data: rows };
  if (cursor === null) return { view };
  return { view, more: { cursor, rows, loading: own?.loading ?? false, failed: own?.failed ?? false } };
}

/** The later rows once the next page is answered: appended, or marked failed for a failure or a wrong shape. */
export function pageArrived(previous: Later, outcome: Outcome, log: (message: string) => void = console.error): Later {
  if (outcome.status === "loading") return previous;
  const page = outcome.status === "done" ? TableDataSchema.safeParse(outcome.body) : null;
  if (!page?.success) {
    if (page) log(`tansu: unexpected response: ${page.error.issues[0]?.message}`);
    return { ...previous, loading: false, failed: true };
  }
  return {
    from: previous.from,
    rows: appendRows(previous.rows, page.data.rows),
    cursor: page.data.nextCursor ?? null,
    loading: false,
    failed: false,
  };
}

export type RowAction = { kind: "own" } | { kind: "source"; href: string } | null;

/** A source as the ingestion contracts name it: the connector's id, and the user's name for the source. */
const CONNECTOR_SOURCE = /^([a-z][a-z0-9-]*):(.+)$/s;

/**
 * What a row offers. A row with a `sourceUrl` was written by a connector
 * and is read-only, with a link to its source: an http or https URL with no
 * credentials, or for `<connector>:<name>` the connector's own `/source`
 * route, which knows where that is. Any other row is the user's own, to
 * edit or delete with the forms the table has.
 */
export function rowAction(row: Row, writable: boolean): RowAction {
  if (row.sourceUrl !== undefined && row.sourceUrl !== null) {
    if (typeof row.sourceUrl !== "string") return null;
    if (/^https?:/i.test(row.sourceUrl)) {
      try {
        const url = new URL(row.sourceUrl);
        return url.username || url.password ? null : { kind: "source", href: url.href };
      } catch {
        return null;
      }
    }
    const [, connector, name] = CONNECTOR_SOURCE.exec(row.sourceUrl) ?? [];
    return connector && name
      ? { kind: "source", href: `/api/p/${connector}/source?${new URLSearchParams({ name })}` }
      : null;
  }
  return writable ? { kind: "own" } : null;
}
