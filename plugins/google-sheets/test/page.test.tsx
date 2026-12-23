import { readFileSync } from "node:fs";
import type { Cell } from "@tansuhq/sdk/tabular";
import { createHarness } from "@tansuhq/sdk/testing";
import { mappingStrings } from "@tansuhq/ui/mapping";
import { type Strings, translator } from "@tansuhq/ui/page";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BridgeInfo } from "../src/bridges.ts";
import plugin from "../src/index.ts";
import { createPanel, type Draft, type Panel } from "../src/pages/panel.ts";
import SheetsPage from "../src/pages/sheets.tsx";
import { Connect, LastSync, Page } from "../src/pages/view.tsx";
import type { Link, Mirror } from "../src/schema.ts";
import type { Report } from "../src/sync.ts";
import { appsScript, EXEC } from "./apps-script.ts";
import { keeper, mapping, SPENDING, sheet, start, URL_OF } from "./fake.ts";
import { google, household, startGoogle } from "./google.ts";

const en = JSON.parse(readFileSync(new URL("../locales/en.json", import.meta.url), "utf8")) as Strings;
const t = translator("google-sheets", {
  "google-sheets": [en],
  mapping: mappingStrings("en"),
  expenses: [{ no: "not this one" }],
});

const TABS: Record<string, Cell[][]> = {
  Spese: SPENDING,
  Vuota: [["Data"]],
  Lunga: [SPENDING[0] as Cell[], ...Array.from({ length: 1500 }, () => SPENDING[1] as Cell[])],
};
async function page(account: string | null = "reader@invented.example", on = true) {
  const { state: google, connect } = sheet(TABS);
  const { rows, provider } = keeper();
  const { fetch } = await start(connect, on ? { "expenses.ingest@1": provider } : {}, account);
  const panel = createPanel(fetch);
  await panel.start();
  return { google, rows, panel, html: () => show(panel) };
}
const show = (panel: Panel) =>
  renderToStaticMarkup(<Page {...{ panel, state: panel.state(), language: "en", t }} />).replaceAll("&#x27;", "'");
const draftOf = (panel: Panel) => panel.state().draft as Draft;

type Props = Record<string, unknown> & { children?: ReactNode };
/** Every element of a tree of components without hooks. */
function elements(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Props>(node)) return [];
  const { type, props } = node;
  if (typeof type === "function" && /^(Page|Card|Connect|DraftEditor|Links|SheetForm|Mirrors|Bridges)$/.test(type.name))
    return elements((type as (props: unknown) => ReactNode)(props));
  return [node, ...(typeof props.children === "function" ? [] : elements(props.children))];
}
const press = async (panel: Panel, text: string) => {
  const tree = elements(<Page {...{ panel, state: panel.state(), language: "en", t }} />);
  const found = tree.find(({ type, props }) => type === "button" && props.children === text);
  if (!found) throw new Error(`no button ${text}`);
  await (found.props.onClick as () => unknown)();
};

describe("the page", () => {
  it("waits for its words, and says when nobody answers", async () => {
    expect(renderToStaticMarkup(<SheetsPage />)).toBe('<div aria-busy="true"></div>');
    const offline = createPanel(() => Promise.reject(new Error("offline")));
    expect(show(offline)).toBe('<div aria-busy="true"></div>');
    await offline.start();
    expect(show(offline)).toContain("The server did not answer");
  });

  it("explains how to get a key before anything else, and what a sheet could fill", async () => {
    const { html } = await page(null, false);
    expect(html()).toContain("create a service account");
    expect(html().match(/<h1[^>]*>[^<]*/g)).toEqual(['<h1 class="font-display text-2xl">Google Sheets']);
    expect(html()).toContain("No plugin of this instance");
    expect(html()).not.toContain(">Open</button>");
  });

  it("goes from a link to a synced tab", async () => {
    const { panel, html, rows } = await page();
    const steps = vi.fn();
    const stop = panel.subscribe(steps);
    expect(html()).toContain("reader@invented.example");
    await panel.open("https://example.org");
    expect(html()).toContain("not the link of a Google Sheet");
    await panel.open(URL_OF);
    expect(html()).toContain("Tab of Household");
    expect(html()).toContain("Choose a tab");
    await panel.choose(1);
    expect(html()).toContain("no rows below its column names");
    await panel.choose(2);
    expect(html()).toContain("The preview shows the first 1000 of 1501 rows.");
    await panel.choose(0);
    expect(draftOf(panel)).toMatchObject({ name: "Spese", mapping: { fields: { date: { column: "Data" } } } });
    expect(html()).toContain("Rows ready: 3.");
    panel.change({ ...draftOf(panel), name: "Home" });
    await press(panel, "Connect and sync");
    expect(panel.state()).toMatchObject({ draft: null, busy: false, outcome: { kind: "saved" } });
    expect(rows()).toHaveLength(3);
    expect(html()).toContain("Expenses, from the tab Spese of Household.");
    expect(html()).toContain("Added: 3. Updated: 0. Deleted: 0. Unchanged: 0.");
    stop();
    const heard = steps.mock.calls.length;
    panel.ask({ id: 1, what: "remove" });
    expect(steps.mock.calls.length).toBe(heard);
  });

  it("connects every tab named as a month", async () => {
    const { panel, html, rows, google } = await page();
    const cells = [
      ["Importo", "Categoria"],
      [4, "Food"],
    ];
    google.tabs.push({ id: 7, title: "2030-01", cells }, { id: 8, title: "2030-02", cells });
    await panel.open(URL_OF);
    expect(html()).toContain("Every tab named as a month, such as 2030-01: 2");
    await panel.choose(null);
    expect(draftOf(panel)).toMatchObject({ tabId: null, tab: "2030-02", name: "Household" });
    expect(html()).toContain("How to read 2030-02");
    expect(html()).toContain("The month the tab is named after");
    await press(panel, "Connect and sync");
    expect(rows()).toEqual(["2030-01 Food 400", "2030-02 Food 400"]);
    expect(html()).toContain("Expenses, from the tabs of Household named as a month.");
    await press(panel, "Change the mapping");
    expect(draftOf(panel)).toMatchObject({ tabId: null, tab: "2030-02" });
  });

  it("changes, pauses, syncs and disconnects a tab", async () => {
    const { panel, html, rows, google } = await page();
    await panel.open(URL_OF);
    await panel.choose(0);
    await panel.save();
    await press(panel, "Change the mapping");
    expect(html()).toContain("Save and sync");
    expect(html()).not.toContain("It cannot change later");
    const draft = draftOf(panel);
    panel.change({ ...draft, mapping: { ...draft.mapping, flip: true } });
    await press(panel, "Save and sync");
    expect(rows()).toContain("2030-01 Food -1250");
    await press(panel, "Pause");
    expect(html()).toContain("Paused");
    await press(panel, "Resume");
    expect(html()).not.toContain("Paused");
    google.fails = "quota";
    await press(panel, "Sync now");
    expect(html()).toContain("Google is asking for fewer requests");
    expect(html()).toContain("The rows are those of");
    google.fails = null;
    await press(panel, "Change the mapping");
    await press(panel, "Disconnect");
    expect(html()).toContain("The sheet stays as it is.");
    await press(panel, "Cancel");
    expect(panel.state().draft).toBeNull();
    panel.ask({ id: 1, what: "remove" });
    await panel.edit(panel.state().links[0] as Link);
    panel.ask({ id: 1, what: "remove" });
    await press(panel, "Disconnect");
    expect(panel.state()).toMatchObject({ draft: null, links: [], outcome: { kind: "removed", deleted: 3 } });
    expect(html()).toContain("No sheet connected yet.");
  });

  it("leaves a sheet behind once the user has read what happens", async () => {
    const { panel, html, google } = await page();
    (google.tabs[0] as { cells: Cell[][] }).cells = [...SPENDING, ["boh", 1, "Food"]];
    await panel.open(URL_OF);
    await panel.choose(0);
    await panel.save();
    await press(panel, "Import and leave the sheet");
    expect(html()).toContain("Tansu reads the sheet one last time.");
    expect(html()).toContain("will not come: 1.");
    google.fails = "quota";
    await press(panel, "Import and leave the sheet");
    expect(html()).toContain("nothing changed hands");
    expect(html()).toContain("Google is asking for fewer requests");
    google.fails = null;
    await panel.sync(panel.state().links[0] as Link);
    await press(panel, "Import and leave the sheet");
    await press(panel, "Import and leave the sheet");
    expect(panel.state()).toMatchObject({ links: [], outcome: { kind: "released", released: 3, dropped: 0 } });
    expect(html()).toContain("Rows now yours: 3.");
    const more = { ...panel.state(), outcome: { kind: "released", released: 1, dropped: 2 } } as const;
    expect(renderToStaticMarkup(<Page {...{ panel, state: more, language: "en", t }} />)).toContain(
      "already there: 2.",
    );
  });

  it("puts a script in a sheet, step by step, then reads the sheet", async () => {
    const { state, transport } = appsScript({ Spese: SPENDING });
    const harness = await createHarness({
      dir: new URL("..", import.meta.url).pathname,
      plugin,
      fetch: transport as unknown as typeof fetch,
    });
    const panel = createPanel((url, init) => harness.request(url.replace("/api/p/google-sheets", ""), init ?? {}));
    const html = () => show(panel);
    await panel.start();
    expect(html()).toContain("Tansu needs a way into your sheet.");
    await panel.bridge(URL_OF);
    const [bridge] = panel.state().bridges as [BridgeInfo];
    expect(html()).toContain("New sheet");
    expect(html()).toContain("Who has access: Anyone");
    expect(html()).toContain("@OnlyCurrentDoc");
    await panel.publish(bridge, EXEC);
    expect(html()).toContain("There is no script at this address");
    state.script = bridge.script;
    await panel.publish(bridge, EXEC);
    expect(html()).toContain("The script answers.");
    expect(html()).toContain("Paste the link of a sheet that has Tansu’s script");
    expect(html()).not.toContain("@OnlyCurrentDoc");
    await panel.open(URL_OF);
    expect(html()).toContain("Tab of Household");
    await press(panel, "New script");
    expect(html()).toContain("Manage deployments");
    expect(html()).toContain(`value="${EXEC}"`);
    await press(panel, "Remove");
    expect(html()).toContain("Tansu forgets the script");
    await press(panel, "Cancel");
    await press(panel, "Remove");
    await press(panel, "Remove");
    expect(panel.state()).toMatchObject({ bridges: [], outcome: { kind: "forgotten" } });
    expect(html()).toContain("Script removed.");
  });

  it("copies Tansu's data to a sheet, says how it went, and stops", async () => {
    const { state, transport } = google(["Mine", "Tansu · Months"]);
    const { harness } = await startGoogle(transport, household([]).providers);
    const panel = createPanel((url, init) => harness.request(url.replace("/api/p/google-sheets", ""), init ?? {}));
    const html = () => show(panel);
    await panel.start();
    expect(html()).toContain("Share the sheet with this address as an editor");
    await panel.mirror(URL_OF);
    expect(html()).toContain("a tab with the name Tansu needs");
    expect(html()).not.toContain("Up to date on");
    state.tabs.pop();
    await press(panel, "Copy now");
    expect(html()).toContain("Up to date on 01/15/2030");
    expect(html()).not.toContain("Left empty");
    await press(panel, "Stop copying");
    expect(html()).toContain("The two tabs stay in the sheet");
    await press(panel, "Cancel");
    await press(panel, "Stop copying");
    await press(panel, "Stop copying");
    expect(panel.state()).toMatchObject({ mirrors: [], outcome: { kind: "stopped" } });
    expect(html()).toContain("The copy has stopped.");
    const report = { at: "2030-01-15T09:30:00.000Z", blank: ["income", "netWorth"] as const };
    const mirror = { id: 1, spreadsheetId: "x", spreadsheetTitle: "T", copiedAt: null, report } as unknown as Mirror;
    const more = { ...panel.state(), mirrors: [mirror, { ...mirror, id: 2, report: null }] };
    expect(renderToStaticMarkup(<Page {...{ panel, state: more, language: "en", t }} />)).toContain(
      "no plugin keeps them: income, net worth.",
    );
  });

  it("says when a tab to change is gone, and does nothing without one chosen", async () => {
    const { panel, html, google } = await page();
    await panel.choose(0);
    await panel.save();
    expect(panel.state()).toMatchObject({ draft: null, outcome: null });
    await panel.open(URL_OF);
    await panel.choose(0);
    await panel.save();
    google.tabs.shift();
    await panel.edit(panel.state().links[0] as Link);
    expect(html()).toContain("The tab is no longer in the sheet.");
  });

  it("opens the link typed in its form", () => {
    const onOpen = vi.fn();
    const onChoose = vi.fn();
    const opened = { spreadsheetId: "x", title: "T", tabs: [{ id: 4, title: "A" }] };
    const tree = elements(<Connect {...{ account: "a", opened, draft: null, busy: false, t, onOpen, onChoose }} />);
    const form = tree.find(({ type }) => type === "form")?.props as { onSubmit(event: object): void };
    vi.stubGlobal(
      "FormData",
      class {
        get = () => URL_OF;
      },
    );
    form.onSubmit({ preventDefault: () => {}, currentTarget: null });
    vi.unstubAllGlobals();
    expect(onOpen).toHaveBeenCalledWith(URL_OF);
    const tabs = tree.find(({ props }) => props.label === "Tab of T")?.props as { onChange(id: string): void };
    tabs.onChange("4");
    expect(onChoose).toHaveBeenCalledWith(4);
    tabs.onChange("months");
    expect(onChoose).toHaveBeenLastCalledWith(null);
  });
});

describe("the last sync", () => {
  const say = (report: Omit<Report, "at"> | null) => {
    const link = { mapping, syncedAt: null, report: report && { at: "2030-01-15T09:30:00.000Z", ...report } } as Link;
    const setup = { account: null, datasets: [], numberLocale: "it-IT", currency: "EUR", currencyExponent: 2 };
    return renderToStaticMarkup(<LastSync {...{ link, setup, language: "en", t }} />);
  };

  it("says what was left out, refused or never read", () => {
    expect(say(null)).toContain("Not synced yet.");
    expect(say({ problem: "no_column", columns: ["Importo", "Data"] })).toContain("reads: Importo, Data.");
    const counts = { inserted: 1, updated: 2, unchanged: 3, deleted: 4 };
    const problem = { line: 7, field: "amount", problem: "unreadable", text: "12,5O" } as const;
    const html = say({
      counts,
      left: { count: 12, first: [problem] },
      rejected: { count: 3, first: [{ line: 9, tab: "2030-02", reason: "expenses:no" }] },
      newColumns: ["Fun"],
    });
    expect(html).toContain("Synced on 15/01/2030");
    expect(html).toContain("Added: 1. Updated: 2. Deleted: 4. Unchanged: 3.");
    expect(html).toContain("Row 7: “12,5O” cannot be read as Amount.");
    expect(html).toContain("And 2 more.");
    expect(html).toContain("nothing was deleted");
    expect(html).toContain("2030-02 · Row 9 was refused: not this one");
    expect(html).toContain("the mapping says nothing about them: Fun.");
  });
});
