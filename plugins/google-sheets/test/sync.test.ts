import type { Cell, Mapping } from "@tansuhq/sdk/tabular";
import { createHarness } from "@tansuhq/sdk/testing";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import { batchesOf } from "../src/batches.ts";
import plugin from "../src/index.ts";
import { type Link, links } from "../src/schema.ts";
import { DAY, ID, keeper, mapping, SPENDING, sheet, start, URL_OF } from "./fake.ts";

const EXPENSES = "expenses.ingest@1";
async function connected(cells: Cell[][] = SPENDING) {
  const { state, connect } = sheet({ Spese: cells, Altro: [] });
  const { rows, owned, provider, batches, state: plugin } = keeper();
  const app = await start(connect, { [EXPENSES]: provider });
  const list = async () => ((await (await app.harness.request("/links")).json()) as { rows: Link[] }).rows;
  const report = async () => (await list())[0]?.report;
  const add = (more: object = {}) =>
    app.send("/links", "POST", { name: "Home", spreadsheetId: ID, tabId: 0, mapping, ...more });
  const sync = () => app.send("/links/sync", "POST", { id: 1 });
  return {
    ...app,
    state,
    plugin,
    rows,
    owned,
    batches,
    list,
    report,
    add,
    sync,
    tab: () => state.tabs[0] as (typeof state.tabs)[0],
  };
}

describe("connecting a tab", () => {
  it("shows the spreadsheet's tabs and a tab's rows, then reads it at once", async () => {
    const { send, add, rows, list, state } = await connected();
    expect((await send("/open", "POST", { url: URL_OF })).body).toEqual({
      spreadsheetId: ID,
      title: "Household",
      tabs: [
        { id: 0, title: "Spese" },
        { id: 1, title: "Altro" },
      ],
    });
    expect((await send("/table", "POST", { spreadsheetId: ID, tab: "Spese" })).body).toEqual({
      tab: "Spese",
      rows: SPENDING,
      total: 4,
    });
    expect((await add()).body).toEqual({ id: 1 });
    expect(rows()).toEqual(["2030-01 Food 1250", "2030-02 Rent 70000", "2030-03 Food 300"]);
    expect(await list()).toMatchObject([
      {
        name: "Home",
        spreadsheetTitle: "Household",
        tabTitle: "Spese",
        paused: false,
        syncedAt: "2030-01-15T09:30:00.000Z",
        report: { counts: { inserted: 3, deleted: 0 } },
      },
    ]);
    expect(state.asked.at(-1)).toBe("read Spese");
  });

  it("is refused with a reason the page can show", async () => {
    const { send, add, list } = await connected();
    const income = {
      ...mapping,
      dataset: "income",
      fields: { month: { column: "a" }, source: { column: "b" }, amount: { column: "c" } },
    };
    for (const [answer, key] of [
      [await send("/open", "POST", { url: "https://example.org" }), "errors.url"],
      [await send("/open", "POST", { url: `${ID}x` }), "problems.not_found"],
      [await send("/table", "POST", { spreadsheetId: ID }), "errors.url"],
      [await send("/table", "POST", { spreadsheetId: ID, tab: "Gone" }), "problems.no_tab"],
      [await add({ name: "" }), "errors.name"],
      [await add({ spreadsheetId: "x" }), "errors.url"],
      [await add({ tabId: 9 }), "problems.no_tab"],
      [await add({ mapping: {} }), "errors.mapping"],
      [await add({ mapping: income }), "problems.no_plugin"],
    ] as const) {
      expect(answer.status).toBe(422);
      const [said] = Object.values((answer.body as { error: { fields: Record<string, string> } }).error.fields);
      expect(said).toBe(`google-sheets:${key}`);
      const [group, name] = key.split(".") as ["errors" | "problems", string];
      expect((en[group] as Record<string, string>)[name]).toBeTruthy();
    }
    await add();
    expect((await add({ name: " HOME " })).body).toMatchObject({
      error: { fields: { name: "google-sheets:errors.nameTaken" } },
    });
    expect(await list()).toHaveLength(1);
  });

  it("needs a key before it reaches any sheet", async () => {
    const harness = await createHarness({ dir: new URL("..", import.meta.url).pathname, plugin });
    expect(await (await harness.request("/setup")).json()).toMatchObject({ account: null, datasets: [] });
    const open = await harness.request("/open", { method: "POST", body: JSON.stringify({ url: URL_OF }) });
    expect(await open.json()).toMatchObject({ error: { fields: { sheet: "google-sheets:problems.credentials" } } });
  });
});

describe("a sync", () => {
  it("makes the plugin hold what the sheet says: new rows, changed ones, and the ones gone", async () => {
    const { add, sync, rows, tab, report } = await connected();
    await add();
    tab().cells = [SPENDING[0] as Cell[], [DAY, 13, "Food"], SPENDING[2] as Cell[], [DAY + 90, 5, "Fun"]];
    await sync();
    expect(rows()).toEqual(["2030-01 Food 1300", "2030-02 Rent 70000", "2030-04 Fun 500"]);
    expect(await report()).toMatchObject({ counts: { inserted: 2, unchanged: 1, deleted: 2 } });
  });

  it.each([
    [
      "a column renamed",
      (cells: Cell[][]) => [["Data", "Euro", "Categoria"], ...cells.slice(1)],
      { problem: "no_column", columns: ["Importo"] },
    ],
    ["a tab emptied", () => [], { problem: "no_column" }],
    ["only a header left", (cells: Cell[][]) => cells.slice(0, 1), { problem: "no_rows" }],
  ])("changes nothing on %s, and says why", async (_what, edit, expected) => {
    const { add, sync, rows, tab, list, harness } = await connected();
    await add();
    const before = rows();
    tab().cells = edit(SPENDING);
    harness.clock.advance(3_600_000);
    await sync();
    expect(rows()).toEqual(before);
    expect(await list()).toMatchObject([
      { syncedAt: "2030-01-15T09:30:00.000Z", report: { at: "2030-01-15T10:30:00.000Z", ...expected } },
    ]);
  });

  it("changes nothing when Google does not answer, or the tab or the plugin is gone", async () => {
    const { add, sync, rows, state, report, harness } = await connected();
    await add();
    for (const [fails, problem] of [
      ["quota", "quota"],
      [new TypeError("a bug"), "failed"],
    ] as const) {
      state.fails = fails;
      await sync();
      expect(await report()).toMatchObject({ problem });
    }
    state.fails = null;
    state.tabs.shift();
    await sync();
    expect(await report()).toMatchObject({ problem: "no_tab" });
    expect(rows()).toHaveLength(3);
    expect(JSON.stringify(harness.logs)).not.toMatch(/Household|Spese|Food/);
  });

  it("keeps the rows of a month with a typo, whatever else changes", async () => {
    const { add, sync, rows, tab, report } = await connected();
    await add();
    // January's amount is a typo, February's row is gone, and March's is another.
    tab().cells = [SPENDING[0] as Cell[], [DAY, "12,5O", "Food"], [DAY + 3, 1, "Fun"], [DAY + 59, 4, "Food"]];
    await sync();
    expect(rows()).toEqual(["2030-01 Food 1250", "2030-01 Fun 100", "2030-03 Food 400"]);
    expect(await report()).toMatchObject({
      left: { count: 1, first: [{ line: 2, field: "amount", problem: "unreadable", text: "12,5O" }] },
    });
    tab().cells = [SPENDING[0] as Cell[], [DAY, 12.5, "Food"]];
    await sync();
    expect(rows()).toEqual(["2030-01 Food 1250"]);
  });

  it("says which rows the plugin refused", async () => {
    const { add, report } = await connected([...SPENDING, [DAY, 1, "Refused"]]);
    await add();
    expect(await report()).toMatchObject({
      rejected: { count: 1, first: [{ line: 5, reason: "expenses:ingest.invalid" }] },
    });
  });

  it("follows the tab and the spreadsheet through a new name", async () => {
    const { add, sync, state, tab, list } = await connected();
    await add();
    state.title = "Casa";
    tab().title = "Uscite";
    await sync();
    expect(await list()).toMatchObject([{ spreadsheetTitle: "Casa", tabTitle: "Uscite", report: { counts: {} } }]);
  });

  it("runs every hour for the links that are not paused, one request for a spreadsheet's tabs", async () => {
    const { add, send, state, harness, report } = await connected();
    await add();
    await add({ name: "Other", tabId: 1 });
    expect(harness.schedules).toMatchObject([{ name: "sync", cadence: { every: "hour", minute: 23 } }]);
    state.asked = [];
    await harness.runJob("sync");
    expect(state.asked).toEqual(["open", "read Spese,Altro"]);
    await send("/links", "PATCH", { id: 1, paused: true });
    await send("/links", "PATCH", { id: 2, paused: true });
    harness.clock.advance(3_600_000);
    await harness.runJob("sync");
    expect(await report()).toMatchObject({ at: "2030-01-15T09:30:00.000Z" });
    harness.close();
    expect(state.asked).toHaveLength(2);
  });
});

describe("every tab named as a month", () => {
  const monthly: Mapping = {
    ...mapping,
    fields: { date: { tab: "month" }, amount: { column: "Importo" }, category: { column: "Categoria" } },
  } as Mapping;
  const month = (...rows: Cell[][]): Cell[][] => [["Importo", "Categoria"], ...rows];

  it("is read with one mapping, and new ones join by themselves", async () => {
    const { state, connect } = sheet({
      "2030-02": month([2, "Food"]),
      Notes: [["x"]],
      "2030-13": month([9, "Food"]),
      "2030-01": month([1, "Food"], [1, "Food"]),
      "2030-03": [],
    });
    const { rows, provider, batches } = keeper();
    const { send, harness } = await start(connect, { [EXPENSES]: provider });
    const report = async () => ((await (await harness.request("/links")).json()) as { rows: Link[] }).rows[0] as Link;
    expect((await send("/table", "POST", { spreadsheetId: ID, tab: null })).body).toEqual({
      tab: "2030-02",
      rows: month([2, "Food"]),
      total: 2,
    });
    const add = { name: "Home", spreadsheetId: ID, tabId: null, mapping: monthly };
    expect((await send("/links", "POST", add)).body).toEqual({ id: 1 });
    expect(rows()).toEqual(["2030-01 Food 100", "2030-01 Food 100", "2030-02 Food 200"]);
    expect(await report()).toMatchObject({ tabId: null, tabTitle: "", report: { counts: { inserted: 3 } } });
    expect((await harness.request("/source?name=home")).headers.get("location")).toBe(URL_OF.split("#")[0]);

    const add3 = state.tabs[4] as (typeof state.tabs)[0];
    add3.cells = month([3, "Fun"], ["3,O", "Food"], [1, "Refused"]);
    await send("/links/sync", "POST", { id: 1 });
    expect(rows()).toContain("2030-03 Fun 300");
    expect((await report()).report).toMatchObject({
      left: { count: 1, first: [{ tab: "2030-03", line: 3, text: "3,O" }] },
      rejected: { count: 1, first: [{ tab: "2030-03", line: 4 }] },
    });

    // A tab without its column: nothing changes, and the report says which.
    const written = batches.length;
    add3.cells = [
      ["Euro", "Categoria"],
      [3, "Fun"],
    ];
    await send("/links/sync", "POST", { id: 1 });
    expect((await report()).report).toMatchObject({ problem: "no_column", columns: ["2030-03: Importo"] });
    state.tabs = state.tabs.filter(({ title }) => title === "Notes");
    await send("/links/sync", "POST", { id: 1 });
    expect((await report()).report).toMatchObject({ problem: "no_month_tabs" });
    expect(batches).toHaveLength(written);
    for (const [path, body] of [
      ["/table", { spreadsheetId: ID, tab: null }],
      ["/links", { ...add, name: "Two" }],
    ] as const)
      expect((await send(path, "POST", body)).body).toMatchObject({
        error: { fields: { sheet: "google-sheets:problems.no_month_tabs" } },
      });
  });
});

describe("a link", () => {
  it("reads its tab another way once changed, but keeps its kind of data", async () => {
    const { add, send, rows } = await connected();
    await add();
    const flipped = { ...mapping, flip: true };
    expect((await send("/links", "PATCH", { id: 1, mapping: flipped })).body).toEqual({ id: 1 });
    expect(rows()).toEqual(["2030-01 Food -1250", "2030-02 Rent -70000", "2030-03 Food -300"]);
    expect((await send("/links", "PATCH", { id: 1, mapping: {} })).status).toBe(422);
    for (const [path, method] of [
      ["/links", "PATCH"],
      ["/links", "DELETE"],
      ["/links/sync", "POST"],
    ] as const) {
      expect((await send(path, method, { id: 9, mapping })).status).toBe(404);
      expect((await send(path, method, {})).status).toBe(404);
    }
  });

  it("goes with its rows, and stays when its plugin is switched off", async () => {
    const { add, send, rows, list } = await connected();
    await add();
    expect((await send("/links", "DELETE", { id: 1 })).body).toEqual({ deleted: 3 });
    expect([rows(), await list()]).toEqual([[], []]);

    const off = await start(sheet({}).connect, {});
    off.harness.sql.all(
      "INSERT INTO google_sheets_links (name, name_key, spreadsheet_id, spreadsheet_title, tab_id, tab_title, mapping) VALUES ('H', 'h', ?, '', 0, '', ?)",
      ID,
      JSON.stringify(mapping),
    );
    expect((await off.send("/links", "DELETE", { id: 1 })).body).toMatchObject({
      error: { fields: { sheet: "google-sheets:problems.no_plugin" } },
    });
  });

  it("keeps its kind of data", async () => {
    const { provider } = keeper();
    const { connect } = sheet({ Spese: SPENDING });
    const { send } = await start(connect, { [EXPENSES]: provider, "income.ingest@1": provider });
    await send("/links", "POST", { name: "Home", spreadsheetId: ID, tabId: 0, mapping });
    const fields = { month: { column: "Data" }, source: { column: "Categoria" }, amount: { column: "Importo" } };
    expect(
      (await send("/links", "PATCH", { id: 1, mapping: { ...mapping, dataset: "income", fields } })).body,
    ).toMatchObject({
      error: { fields: { mapping: "google-sheets:errors.dataset" } },
    });
  });

  it("tells a row where it was written", async () => {
    const { add, harness } = await connected();
    await add();
    const to = async (name: string) => (await harness.request(`/source?name=${name}`)).headers.get("location");
    expect(await to("home")).toBe(URL_OF);
    expect(await to("gone")).toBe("/p/google-sheets/sheets");
  });

  it("mirrors its table in Drizzle", async () => {
    const { harness } = await connected();
    const { name, columns } = getTableConfig(links);
    const sql = harness.sql.all(`PRAGMA table_info(${name})`) as Record<string, string | number | null>[];
    expect(sql.map((c) => [c.name, c.type, c.notnull === 1 || c.pk === 1, c.dflt_value !== null])).toEqual(
      columns.map((c) => [c.name, c.getSQLType().toUpperCase(), c.notNull || c.primary, c.default !== undefined]),
    );
  });
});

describe("leaving a sheet behind", () => {
  it("syncs once more, then the rows are the user's and the sheet is no longer read", async () => {
    const { add, send, tab, owned, list, harness, state } = await connected();
    await add();
    tab().cells = [...SPENDING, [DAY + 90, 5, "Fun"]];
    expect((await send("/links/release", "POST", { id: 1 })).body).toEqual({ released: 4, dropped: 0 });
    expect([owned(), await list()]).toEqual([4, []]);
    state.asked = [];
    await harness.runJob("sync");
    expect(state.asked).toEqual([]);
    expect(owned()).toBe(4);
    expect((await send("/links/release", "POST", { id: 1 })).status).toBe(404);
  });

  it("hands nothing over when the last sync fails, even half way", async () => {
    const many = Array.from({ length: 3000 }, (_, i): Cell[] => [DAY, i + 1, "Food"]);
    const later = many.map(([, amount, name]): Cell[] => [DAY + 40, amount, name]);
    const { add, send, tab, plugin, owned, rows, list, state } = await connected();
    await add();
    const refused = async (problem: string) => {
      expect((await send("/links/release", "POST", { id: 1 })).body).toMatchObject({
        error: { fields: { sheet: "google-sheets:errors.lastSync" } },
      });
      expect(owned()).toBe(0);
      expect(await list()).toMatchObject([{ paused: false, report: { problem } }]);
    };
    state.fails = "quota";
    await refused("quota");
    state.fails = null;
    plugin.fails = "ingest";
    tab().cells = [SPENDING[0] as Cell[], ...many, ...later];
    await refused("failed");
    // January went in; the rows of the other months are still the old ones.
    expect(rows()).toHaveLength(3000 + 2);
    plugin.fails = "release";
    tab().cells = SPENDING;
    // The answer is the host's plain "Internal Server Error".
    await expect(send("/links/release", "POST", { id: 1 })).rejects.toThrow("Internal S");
    expect(owned()).toBe(0);
    expect(await list()).toMatchObject([{ paused: false }]);
  });

  it("leaves behind only the rows the user was told of", async () => {
    const { add, send, owned, tab } = await connected([...SPENDING, [DAY, "12,5O", "Food"]]);
    await add();
    tab().cells.push([DAY, 1, "Refused"]);
    const release = (left: number) => send("/links/release", "POST", { id: 1, left });
    expect((await release(1)).body).toMatchObject({ error: { fields: { sheet: "google-sheets:errors.leftRows" } } });
    expect(owned()).toBe(0);
    expect((await release(2)).body).toEqual({ released: 3, dropped: 0 });
  });
});

describe("a tab too long for one batch", () => {
  const rows = (month: string, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      externalId: `${month} ${i}`,
      line: i,
      values: { date: `${month}-01` },
    }));
  const shape = (batches: ReturnType<typeof batchesOf>) =>
    batches?.map(({ mode, scope, rows }) => [mode, scope && `${scope.from} ${scope.to}`, rows.length]);

  it("goes in snapshots of whole months that leave no gap, over the months written before too", () => {
    const all = [...rows("2030-01", 3000), ...rows("2030-03", 3000), ...rows("2030-04", 100)];
    expect(shape(batchesOf({ rows: all, problems: [] }, { from: "2029-12", to: "2030-06" }))).toEqual([
      ["snapshot", "2029-12 2030-02", 3000],
      ["snapshot", "2030-03 2030-06", 3100],
    ]);
    expect(shape(batchesOf({ rows: rows("2030-01", 5000), problems: [] }, null))).toEqual([
      ["snapshot", undefined, 5000],
    ]);
    expect(batchesOf({ rows: rows("2030-01", 5001), problems: [] }, null)).toBeNull();
  });

  it("covers no more months at once than a contract takes", () => {
    const typo = { line: 1, field: "amount", problem: "unreadable", text: "", month: "2030-01" } as const;
    expect(
      shape(batchesOf({ rows: rows("2030-01", 1), problems: [typo] }, { from: "1960-01", to: "2030-02" })),
    ).toEqual([
      ["snapshot", "1960-01 2009-12", 0],
      ["snapshot", "2010-01 2029-12", 0],
      ["upsert", undefined, 1],
      ["snapshot", "2030-02 2030-02", 0],
    ]);
    expect(batchesOf({ rows: [], problems: [typo] }, null)).toEqual([]);
  });
});
