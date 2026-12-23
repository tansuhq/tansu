import { getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { type Mirror, mirrors } from "../src/schema.ts";
import { DAY, ID, mapping, URL_OF } from "./fake.ts";
import { ACCOUNT, google, household, type Spent, shown, startGoogle } from "./google.ts";

const SPENT: Spent[] = [
  { date: "2030-01-01", amount: 1250, merchant: "=1+1" },
  { date: "2030-02-01", amount: -300 },
];
async function app(titles?: string[], { spent = SPENT, without = [] as string[], language = "en" } = {}) {
  const { state, transport, tab } = google(titles);
  const { state: home, providers } = household(spent);
  const { harness, send } = await startGoogle(
    transport,
    Object.fromEntries(Object.entries(providers).filter(([id]) => !without.includes(id))),
    language,
  );
  const list = async () => ((await (await harness.request("/mirrors")).json()) as { rows: Mirror[] }).rows;
  return {
    state,
    home,
    tab,
    harness,
    send,
    list,
    add: () => send("/mirrors", "POST", { url: URL_OF }),
    copy: () => send("/mirrors/copy", "POST", { id: 1 }),
    problem: async () => (await list())[0]?.report?.problem,
  };
}
const HEADER = ["Date", "Amount", "Category", "Merchant", "Description"];

describe("a copy of Tansu's data in a sheet", () => {
  it("goes in two protected tabs of its own, as values", async () => {
    const { add, tab, state, list } = await app();
    expect((await add()).body).toEqual({ id: 1 });
    expect(shown(tab("Tansu · Expenses"))).toEqual([
      HEADER,
      [DAY, 12.5, "Food", "=1+1", null],
      [DAY + 31, -3, "Food", null, null],
    ]);
    expect(shown(tab("Tansu · Months"))).toEqual([
      ["Month", "Expenses", "Income", "Net worth"],
      [DAY, 12.5, null, -20],
      [DAY + 31, null, 2000, null],
    ]);
    expect(tab("Tansu · Months")?.rows[1]?.[0]?.userEnteredFormat?.numberFormat.pattern).toBe("yyyy-mm");
    expect(state.tabs.map(({ editors }) => editors)).toEqual([null, [ACCOUNT], [ACCOUNT]]);
    expect(shown(tab("Mine"))).toEqual([]);
    expect(await list()).toMatchObject([
      {
        spreadsheetTitle: "Household",
        copiedAt: "2030-01-15T09:30:00.000Z",
        report: { at: "2030-01-15T09:30:00.000Z", blank: [] },
      },
    ]);
  });

  it("follows the data every hour, clears what is gone, and writes only when something changed", async () => {
    const { add, tab, state, home, harness, list } = await app();
    await add();
    harness.clock.advance(3_600_000);
    await harness.runJob("sync");
    expect(state.writes).toBe(1);
    expect(await list()).toMatchObject([{ copiedAt: "2030-01-15T10:30:00.000Z" }]);
    home.spent = SPENT.slice(1);
    harness.clock.advance(3_600_000);
    await harness.runJob("sync");
    expect(shown(tab("Tansu · Expenses"))).toEqual([HEADER, [DAY + 31, -3, "Food", null, null]]);
    // The user renamed one tab and deleted the other: Tansu knows its own by number.
    (tab("Tansu · Expenses") as { title: string }).title = "Uscite";
    state.tabs = state.tabs.filter(({ title }) => title !== "Tansu · Months");
    harness.clock.advance(3_600_000);
    await harness.runJob("sync");
    expect(state.tabs.map(({ title }) => title)).toEqual(["Mine", "Uscite", "Tansu · Months"]);
  });

  it("never writes over a formula, nor in a tab it did not add", async () => {
    const { add, copy, tab, state, home, problem } = await app(["Mine", "tansu · months"]);
    await add();
    expect(await problem()).toBe("tab_taken");
    expect([state.writes, state.tabs.length]).toEqual([0, 2]);
    state.tabs.pop();
    await copy();
    expect(await problem()).toBeUndefined();
    const rows = tab("Tansu · Expenses")?.rows ?? [];
    rows[1]?.push({ userEnteredValue: { formulaValue: "=B2*2" } });
    home.spent = [];
    await copy();
    expect(await problem()).toBe("formula");
    expect(shown(tab("Tansu · Expenses"))?.[1]).toEqual([DAY, 12.5, "Food", "=1+1", null, "formula =B2*2"]);
    rows[1]?.pop();
    await copy();
    expect(shown(tab("Tansu · Expenses"))).toEqual([HEADER]);
  });

  it("leaves out what came from the same sheet, and never reads its own tabs back", async () => {
    const { harness, add, tab, send, state, list } = await app(undefined, {
      spent: [
        ...SPENT,
        { date: "2030-03-01", amount: 1, source: "google-sheets:Home" },
        { date: "2030-03-02", amount: 2, source: "csv:Bank" },
      ],
    });
    harness.sql.all(
      "INSERT INTO google_sheets_links (name, name_key, spreadsheet_id, spreadsheet_title, tab_id, tab_title, mapping, paused) VALUES ('Home', 'home', ?, '', 0, '', ?, 1)",
      ID,
      JSON.stringify(mapping),
    );
    await add();
    expect(shown(tab("Tansu · Expenses"))?.slice(3)).toEqual([[DAY + 60, 0.02, "Food", null, null]]);
    expect(shown(tab("Tansu · Months"))).toEqual([
      ["Month", "Expenses", "Income", "Net worth"],
      [DAY, null, null, -20],
      [DAY + 31, null, 2000, null],
    ]);
    expect(await list()).toMatchObject([{ report: { blank: ["expenses"] } }]);
    expect((await send("/open", "POST", { url: URL_OF })).body.tabs).toEqual([{ id: 0, title: "Mine" }]);
    const own = state.tabs[1]?.id;
    expect((await send("/links", "POST", { name: "Loop", spreadsheetId: ID, tabId: own, mapping })).status).toBe(422);
  });

  it("goes in pieces when it is long, and each month's totals without the plugins that are off", async () => {
    const spent = Array.from({ length: 12_000 }, (_, i): Spent => ({ date: "2030-01-01", amount: i + 1 }));
    const { add, copy, tab, state, home, list } = await app(undefined, {
      spent,
      language: "it",
      without: ["monthly-income@1", "net-worth-series@1"],
    });
    await add();
    expect(state.writes).toBe(3);
    const rows = shown(tab("Tansu · Spese")) ?? [];
    expect([rows.length, rows[5000]?.[1], rows.at(-1)?.[1]]).toEqual([12_001, 50, 120]);
    expect(shown(tab("Tansu · Mesi"))?.[0]).toEqual(["Mese", "Spese", "Entrate", "Patrimonio netto"]);
    expect(await list()).toMatchObject([{ report: { blank: ["income", "netWorth"] } }]);
    home.spent = spent.slice(0, 6000);
    await copy();
    expect(tab("Tansu · Spese")?.rows).toHaveLength(6001);
  });

  it("adds no tab of expenses when no plugin keeps any", async () => {
    const { add, state } = await app(undefined, { without: ["expense-transactions@1"] });
    await add();
    expect(state.tabs.map(({ title }) => title)).toEqual(["Mine", "Tansu · Months"]);
  });

  it("says why it could not write, and logs no name and no amount", async () => {
    const { add, state, problem, harness, send, home, copy } = await app();
    state.mayWrite = false;
    await add();
    expect(await problem()).toBe("not_editor");
    state.mayWrite = true;
    home.spent = null as never;
    await copy();
    expect(await problem()).toBe("failed");
    expect(JSON.stringify(harness.logs)).not.toMatch(/Household|Food|1250/);
    expect((await add()).body).toMatchObject({ error: { fields: { url: "google-sheets:errors.mirrored" } } });
    expect((await send("/mirrors", "POST", { url: "https://example.org" })).body).toMatchObject({
      error: { fields: { url: "google-sheets:errors.url" } },
    });
  });

  it("stops, and leaves its tabs in the sheet", async () => {
    const { add, send, state, harness, list } = await app();
    await add();
    expect((await send("/mirrors", "DELETE", { id: 1 })).body).toEqual({ id: 1 });
    expect(await list()).toEqual([]);
    state.asked = [];
    await harness.runJob("sync");
    expect(state.asked).toEqual([]);
    expect(state.tabs).toHaveLength(3);
    for (const [path, method] of [
      ["/mirrors", "DELETE"],
      ["/mirrors/copy", "POST"],
    ] as const)
      expect((await send(path, method, { id: 1 })).status).toBe(404);
  });

  it("mirrors its table in Drizzle", async () => {
    const { harness } = await app();
    const { name, columns } = getTableConfig(mirrors);
    const sql = harness.sql.all(`PRAGMA table_info(${name})`) as Record<string, string | number | null>[];
    expect(sql.map((c) => [c.name, c.type, c.notnull === 1 || c.pk === 1])).toEqual(
      columns.map((c) => [c.name, c.getSQLType().toUpperCase(), c.notNull || c.primary]),
    );
  });
});

it("reaches no sheet, to write either, before there is a key", async () => {
  const { default: plugin } = await import("../src/index.ts");
  const { createHarness } = await import("@tansuhq/sdk/testing");
  const harness = await createHarness({ dir: new URL("..", import.meta.url).pathname, plugin });
  const answer = await harness.request("/mirrors", { method: "POST", body: JSON.stringify({ url: URL_OF }) });
  expect(await answer.json()).toMatchObject({ error: { fields: { url: "google-sheets:problems.credentials" } } });
});
