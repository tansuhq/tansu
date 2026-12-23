import type { IngestResult, ReleaseResult } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { type Cell, DATASET_IDS, type DatasetId, datasetOf, type MappedTable, mapTable } from "@tansuhq/sdk/tabular";
import { eq } from "drizzle-orm";
import { batchesOf, monthOf, spanOf } from "./batches.ts";
import { type SheetClient, SheetError, type SheetProblem, type Spreadsheet } from "./client.ts";
import { type Link, links } from "./schema.ts";

// A sync makes each plugin hold what the sheet says (ADR 0008, read with
// mapping). It reads everything before it writes anything, and writes nothing
// when what it read cannot be right.

/** Why a sync wrote nothing, as the page says it (`google-sheets:problems.<code>`). */
export type SyncProblem =
  | SheetProblem
  /** The plugin that keeps this data is switched off. */
  | "no_plugin"
  /** Columns the mapping reads are not in the tab. */
  | "no_column"
  /** Not one row could be read: more likely a sheet being rearranged than one emptied. */
  | "no_rows"
  | "too_long"
  | "failed";

type Counts = Record<"inserted" | "updated" | "unchanged" | "deleted", number>;
/** How a try went. */
export type Report = {
  at: string;
  /** Set when nothing was written. */
  problem?: SyncProblem;
  /** With `no_column`, which ones. */
  columns?: string[];
  counts?: Counts;
  /** Rows left out, the first of them in full. */
  left?: { count: number; first: MappedTable["problems"] };
  /** Rows the plugin that keeps them refused. */
  rejected?: { count: number; first: { line: number; reason: string }[] };
  /** Columns a wide mapping does not mention. */
  newColumns?: string[];
};

/** The ingestion client of the plugin that keeps a dataset. */
export type Keeper = {
  ingest(batch: {
    source: string;
    mode: "upsert" | "snapshot";
    rows: unknown[];
    scope?: object;
  }): Promise<IngestResult>;
  release(query: { source: string }): Promise<ReleaseResult>;
};
type Api = Pick<HostApi, "db" | "contracts" | "clock" | "instance" | "logger">;

export const keeperOf = ({ contracts }: Pick<Api, "contracts">, dataset: DatasetId) =>
  contracts.get(datasetOf(dataset).contract) as Keeper | null;
/** The datasets some plugin takes, on this instance. */
export const available = (api: Pick<Api, "contracts">): DatasetId[] =>
  DATASET_IDS.filter((id) => keeperOf(api, id) !== null);
export const sourceOf = ({ name }: Pick<Link, "name">) => `google-sheets:${name}`;

const SHOWN = 10;
const first = <T>(all: readonly T[]) => ({ count: all.length, first: all.slice(0, SHOWN) });

/** Writes one link's tab, and says how it went. */
async function write(api: Api, link: Link, table: Cell[][]): Promise<Omit<Report, "at">> {
  const keeper = keeperOf(api, link.mapping.dataset);
  if (!keeper) return { problem: "no_plugin" };
  const mapped = mapTable(table, link.mapping, api.instance.currencyExponent);
  const { rows, problems, noColumn, newColumns } = mapped;
  if (noColumn.length > 0) return { problem: "no_column", columns: noColumn };
  const left = problems.length > 0 ? { left: first(problems) } : {};
  if (rows.length === 0) return { problem: "no_rows", ...left };

  const written = link.firstMonth && link.lastMonth ? { from: link.firstMonth, to: link.lastMonth } : null;
  const batches = batchesOf(mapped, written);
  if (!batches) return { problem: "too_long" };
  // Kept before the rows are written: if a batch fails, the next sync still knows where to look for what is gone.
  const now = spanOf(rows.map(monthOf));
  const span = spanOf([now, written].flatMap((range) => (range ? [range.from, range.to] : [])));
  await api.db
    .update(links)
    .set({ firstMonth: span?.from ?? null, lastMonth: span?.to ?? null })
    .where(eq(links.id, link.id));

  const counts: Counts = { inserted: 0, updated: 0, unchanged: 0, deleted: 0 };
  const lines = new Map(rows.map(({ externalId, line }) => [externalId, line]));
  const rejected: { line: number; reason: string }[] = [];
  for (const batch of batches) {
    const result = await keeper.ingest({ source: sourceOf(link), ...batch });
    for (const count of Object.keys(counts) as (keyof Counts)[]) counts[count] += result[count];
    for (const { externalId, reason } of result.rejected)
      rejected.push({ line: lines.get(externalId) as number, reason });
  }
  return {
    counts,
    ...left,
    ...(rejected.length > 0 && { rejected: first(rejected) }),
    ...(newColumns.length > 0 && { newColumns }),
  };
}

/** The spreadsheet's names now, and the cells of the tabs the links read. */
async function read(client: SheetClient, all: readonly Link[]) {
  const spreadsheet = await client.open();
  const titles = new Map(spreadsheet.tabs.map(({ id, title }) => [id, title]));
  const wanted = [...new Set(all.flatMap(({ tabId }) => titles.get(tabId as number) ?? []))];
  const tables = await client.read(wanted);
  return { spreadsheet, tables: new Map(wanted.map((title, i) => [title, tables[i] as Cell[][]])) };
}

export type Connect = (spreadsheetId: string) => SheetClient;

/**
 * Syncs these links. Those of one spreadsheet are read together, and one that
 * fails says so in its report and leaves the others to go on.
 */
export async function syncLinks(api: Api, connect: Connect, all: readonly Link[], signal: AbortSignal): Promise<void> {
  const report = async (
    link: Link,
    result: Omit<Report, "at">,
    names: { spreadsheet: Spreadsheet; tab: string } | null,
  ) => {
    const at = api.clock.now().toISOString();
    await api.db
      .update(links)
      .set({
        report: { at, ...result },
        ...(!result.problem && { syncedAt: at }),
        ...(names && { spreadsheetTitle: names.spreadsheet.title, tabTitle: names.tab }),
      })
      .where(eq(links.id, link.id));
    const { problem = null, counts = {}, left } = result;
    api.logger.info("sheet synced", { link: link.id, problem, ...counts, left: left?.count ?? 0 });
  };
  for (const [id, mine] of Map.groupBy(all, ({ spreadsheetId }) => spreadsheetId)) {
    if (signal.aborted) return;
    let sheet: Awaited<ReturnType<typeof read>>;
    try {
      sheet = await read(connect(id), mine);
    } catch (error) {
      // A tab renamed between the two requests: the next sync finds it.
      const problem = error instanceof SheetError ? error.problem : "failed";
      for (const link of mine) await report(link, { problem }, null);
      continue;
    }
    for (const link of mine) {
      const tab = sheet.spreadsheet.tabs.find((each) => each.id === link.tabId)?.title;
      const table = tab === undefined ? undefined : sheet.tables.get(tab);
      if (tab === undefined || !table) {
        await report(link, { problem: "no_tab" }, null);
        continue;
      }
      const result = await write(api, link, table).catch((error: Error) => {
        api.logger.error("sheet sync failed", { link: link.id, error });
        return { problem: "failed" as const };
      });
      await report(link, result, { spreadsheet: sheet.spreadsheet, tab });
    }
  }
}
