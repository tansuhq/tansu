import { type ContractImplementation, checkRows, ExpenseRowSchema, type ExpensesIngest } from "@tansuhq/contracts";
import type { Cell, Mapping } from "@tansuhq/sdk/tabular";
import { createHarness } from "@tansuhq/sdk/testing";
import { type SheetClient, SheetError, type SheetProblem } from "../src/client.ts";
import { googleSheets } from "../src/index.ts";

export const ID = "1InventedSpreadsheetIdentifier_-0";
export const URL_OF = `https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`;

/** An invented spreadsheet the test edits, and what Google would say of it. */
export function sheet(tabs: Record<string, Cell[][]>) {
  const state = {
    title: "Household",
    tabs: Object.entries(tabs).map(([title, cells], id) => ({ id, title, cells })),
    fails: null as SheetProblem | Error | null,
    asked: [] as string[],
  };
  const answer = <T>(what: string, value: () => T) => {
    state.asked.push(what);
    if (state.fails instanceof Error) throw state.fails;
    if (state.fails) throw new SheetError(state.fails);
    return value();
  };
  const connect = (id: string): SheetClient => ({
    open: async () =>
      answer("open", () => {
        if (id !== ID) throw new SheetError("not_found");
        return { title: state.title, tabs: state.tabs.map(({ id, title }) => ({ id, title })) };
      }),
    read: async (titles) =>
      answer(`read ${titles.join()}`, () =>
        titles.map((title) => {
          const tab = state.tabs.find((each) => each.title === title);
          if (!tab) throw new SheetError("no_tab");
          return tab.cells;
        }),
      ),
  });
  return { state, connect };
}

type Batch = Parameters<ContractImplementation<ExpensesIngest>["ingest"]>[0];
type Row = { externalId: string; date: string; amount: number; category: string };

/** A made-up plugin that keeps expenses as `expenses.ingest@1` says. */
export function keeper() {
  const state = { fails: null as "ingest" | "release" | null };
  let kept: (Row & { source: string })[] = [];
  const batches: Batch[] = [];
  return {
    batches,
    state,
    owned: () => kept.filter(({ source }) => source === "").length,
    /** What is kept, as `YYYY-MM category amount`. */
    rows: () => kept.map(({ date, category, amount }) => `${date.slice(0, 7)} ${category} ${amount}`).sort(),
    provider: {
      ingest(batch: Batch) {
        // Half way: the first batch of a sync goes in, the second does not.
        if (state.fails === "ingest" && batch.scope && batches.at(-1)?.scope) throw new Error("full disk");
        batches.push(batch);
        const { rows: good, rejected } = checkRows(batch, ExpenseRowSchema, ({ date }) => date.slice(0, 7));
        const rows = good.filter(({ category }) => category !== "Refused");
        const counts = { inserted: 0, updated: 0, unchanged: 0, deleted: 0 };
        const inScope = ({ date }: Row) =>
          !batch.scope || (date.slice(0, 7) >= batch.scope.from && date.slice(0, 7) <= batch.scope.to);
        const sent = new Set(rows.map(({ externalId }) => externalId));
        kept = kept.filter((row) => {
          const gone =
            batch.mode === "snapshot" && row.source === batch.source && inScope(row) && !sent.has(row.externalId);
          if (gone) counts.deleted++;
          return !gone;
        });
        for (const row of rows) {
          if (kept.some((old) => old.source === batch.source && old.externalId === row.externalId)) counts.unchanged++;
          else {
            kept.push({ ...row, source: batch.source });
            counts.inserted++;
          }
        }
        const refused = good.filter(({ category }) => category === "Refused");
        return {
          ...counts,
          rejected: [
            ...rejected.map(({ externalId }) => ({ externalId, reason: "expenses:ingest.invalid" })),
            ...refused.map(({ externalId }) => ({ externalId, reason: "expenses:ingest.invalid" })),
          ],
        };
      },
      release({ source }: { source: string }) {
        if (state.fails === "release") throw new Error("full disk");
        const released = kept.filter((row) => row.source === source).length;
        kept = kept.map((row) => (row.source === source ? { ...row, source: "" } : row));
        return { released, dropped: 0 };
      },
    },
  };
}

export async function start(
  connect: (id: string) => SheetClient,
  providers: Record<string, ReturnType<typeof keeper>["provider"]>,
  account: string | null = "reader@invented.example",
) {
  const dir = new URL("..", import.meta.url).pathname;
  const connectWriter = () => {
    throw new Error("nothing here writes");
  };
  const plugin = googleSheets(() => ({ connect, connectWriter, account: () => account }));
  const harness = await createHarness({ dir, plugin, providers });
  const send = async (path: string, method: string, body: unknown) => {
    const response = await harness.request(path, {
      method,
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const fetch = (url: string, init?: RequestInit) =>
    harness.request(url.replace("/api/p/google-sheets", ""), init ?? {});
  return { harness, send, fetch };
}

export const mapping: Mapping = {
  shape: "long",
  dataset: "expenses",
  headerRow: 1,
  notation: { decimal: ",", dates: "dmy" },
  fields: { date: { column: "Data" }, amount: { column: "Importo" }, category: { column: "Categoria" } },
};
/** 1 January 2030, as a sheet counts days. */
export const DAY = 47_484;
export const SPENDING: Cell[][] = [
  ["Data", "Importo", "Categoria"],
  [DAY, 12.5, "Food"],
  [DAY + 31, 700, "Rent"],
  [DAY + 59, 3, "Food"],
];
