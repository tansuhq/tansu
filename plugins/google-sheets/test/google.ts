import type { Money } from "@tansuhq/contracts";
import { createHarness } from "@tansuhq/sdk/testing";
import { googleSheets } from "../src/index.ts";
import { restClient } from "../src/rest-client.ts";
import { ID } from "./fake.ts";

// An invented Google: the few requests of the Sheets API the plugin makes,
// with the rules that matter to someone else's sheet. It applies a batch
// whole or not at all, refuses a tab's number or name twice, and refuses an
// account a protected tab does not name.

export const ACCOUNT = "writer@invented.example";
type CellData = {
  userEnteredValue?: { stringValue?: string; numberValue?: number; formulaValue?: string };
  userEnteredFormat?: { numberFormat: { pattern: string } };
};
export type FakeTab = { id: number; title: string; rows: CellData[][]; editors: string[] | null };
type Grid = { rowCount: number; columnCount: number };
type Request = {
  addSheet?: { properties: { sheetId: number; title: string; gridProperties: Grid } };
  addProtectedRange?: {
    protectedRange: { range: { sheetId: number }; warningOnly: boolean; editors: { users: string[] } };
  };
  updateSheetProperties?: { properties: { sheetId: number; gridProperties: Grid }; fields: string };
  updateCells?: {
    range: { sheetId: number; startRowIndex: number; endRowIndex?: number };
    rows: { values: CellData[] }[];
    fields: string;
  };
};

const refusal = (status: number, code: string) => Response.json({ error: { status: code } }, { status });

export function google(titles: string[] = ["Mine"]) {
  const state = {
    tabs: titles.map((title, id): FakeTab => ({ id, title, rows: [], editors: null })),
    mayWrite: true,
    /** How many batches were applied. */
    writes: 0,
    asked: [] as string[],
  };

  function apply(tabs: FakeTab[], request: Request) {
    const tabOf = (id: number) => {
      const tab = tabs.find((each) => each.id === id);
      if (!tab || (tab.editors && !tab.editors.includes(ACCOUNT))) throw new Error("refused");
      return tab;
    };
    if (request.addSheet) {
      const { sheetId: id, title } = request.addSheet.properties;
      if (tabs.some((tab) => tab.id === id || tab.title.toLowerCase() === title.toLowerCase()))
        throw new Error("taken");
      tabs.push({ id, title, rows: [], editors: null });
    } else if (request.addProtectedRange) {
      const { range, editors, warningOnly } = request.addProtectedRange.protectedRange;
      if (warningOnly) throw new Error("not a protection");
      tabOf(range.sheetId).editors = editors.users;
    } else if (request.updateSheetProperties) {
      const { sheetId, gridProperties } = request.updateSheetProperties.properties;
      const tab = tabOf(sheetId);
      tab.rows = tab.rows.slice(0, gridProperties.rowCount).map((row) => row.slice(0, gridProperties.columnCount));
    } else if (request.updateCells) {
      const { range, rows } = request.updateCells;
      const tab = tabOf(range.sheetId);
      const after = range.endRowIndex === undefined ? [] : tab.rows.slice(range.endRowIndex);
      tab.rows = [...tab.rows.slice(0, range.startRowIndex), ...rows.map(({ values }) => values), ...after];
    } else throw new Error("unknown request");
  }

  const transport = async (input: globalThis.Request) => {
    const url = new URL(input.url);
    state.asked.push(`${input.method} ${url.pathname.split(ID)[1]}`);
    if (input.method === "POST") {
      if (!state.mayWrite) return refusal(403, "PERMISSION_DENIED");
      const next = structuredClone(state.tabs);
      try {
        for (const request of ((await input.json()) as { requests: Request[] }).requests) apply(next, request);
      } catch {
        return refusal(400, "INVALID_ARGUMENT");
      }
      state.tabs = next;
      state.writes++;
      return Response.json({ spreadsheetId: ID });
    }
    const ranges = url.searchParams.getAll("ranges").map((range) => range.slice(1, -1).replaceAll("''", "'"));
    if (ranges.length > 0) {
      const formulas = ({ rows }: FakeTab) =>
        rows.map((row) => ({
          values: row.map(({ userEnteredValue: { formulaValue } = {} }) =>
            formulaValue === undefined ? {} : { userEnteredValue: { formulaValue } },
          ),
        }));
      return Response.json({
        sheets: state.tabs
          .filter(({ title }) => ranges.includes(title))
          .map((tab) => ({ data: [{ rowData: formulas(tab) }] })),
      });
    }
    return Response.json({
      properties: { title: "Household" },
      sheets: state.tabs.map(({ id, title }) => ({ properties: { sheetId: id, title } })),
    });
  };
  return { state, transport, tab: (title: string) => state.tabs.find((tab) => tab.title === title) };
}

/** What a tab shows: numbers and texts as they are typed, a formula with a mark. */
export const shown = (tab: FakeTab | undefined) =>
  tab?.rows.map((row) =>
    row.map(({ userEnteredValue: value }) =>
      value?.formulaValue ? `formula ${value.formulaValue}` : (value?.stringValue ?? value?.numberValue ?? null),
    ),
  );

export type Spent = { date: string; amount: Money; merchant?: string; source?: string };

/** Made-up plugins that answer what a copy reads. */
export function household(spent: Spent[]) {
  const state = { spent };
  const month = (at: string, total: number, status = "complete") => ({ month: at, status, total });
  const providers = {
    "expense-transactions@1": {
      categories: () => [{ id: "1", name: "Food", fixed: false, order: 1 }],
      list({ cursor, limit = 500 }: { cursor?: string | null; limit?: number }) {
        const from = Number(cursor ?? 0);
        const rows = state.spent.slice(from, from + limit).map(({ date, amount, merchant, source }, i) => ({
          id: String(from + i),
          date,
          precision: "day",
          amount,
          categoryId: "1",
          merchant: merchant ?? null,
          description: null,
          source: source ?? null,
          externalId: source ? String(from + i) : null,
          version: 1,
        }));
        return { rows, nextCursor: from + limit < state.spent.length ? String(from + limit) : null };
      },
    },
    "monthly-expenses@1": {
      series: () => [
        { ...month("2029-12", 0, "none"), fixed: 0, byCategory: [] },
        { ...month("2030-01", 1250), fixed: 0, byCategory: [{ categoryId: "1", amount: 1250 }] },
      ],
    },
    "monthly-income@1": {
      sources: () => [],
      series: () => [{ ...month("2030-02", 200000), bySource: [] }],
    },
    "net-worth-series@1": {
      series: () => [{ month: "2030-01", assets: 5000, liabilities: 7000, netWorth: -2000, byClass: [] }],
    },
  };
  return { state, providers };
}

/** The plugin over the invented Google, signed in as `ACCOUNT`. */
export async function startGoogle(
  transport: ReturnType<typeof google>["transport"],
  providers: Record<string, object>,
  language = "en",
) {
  const plugin = googleSheets(({ http, signal }) => {
    const connect = (id: string) =>
      restClient({ id, fetch: http.fetch, signal, account: ACCOUNT, token: async () => "t", wait: async () => {} });
    return { connect, connectWriter: connect, account: () => ACCOUNT };
  });
  const harness = await createHarness({
    dir: new URL("..", import.meta.url).pathname,
    plugin,
    providers,
    fetch: transport as typeof fetch,
    instance: { language },
  } as Parameters<typeof createHarness>[0]);
  const send = async (path: string, method: string, body: unknown) => {
    const response = await harness.request(path, {
      method,
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { harness, send };
}
