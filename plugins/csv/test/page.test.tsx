import { readFileSync } from "node:fs";
import { type MappedRow, type Mapping, mapTable, type WideMapping } from "@tansuhq/sdk/tabular";
import { mappingStrings } from "@tansuhq/ui/mapping";
import { type Fetch, Refused, type Strings, translator } from "@tansuhq/ui/page";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { batches, importRows, load, release, undo } from "../src/pages/api.ts";
import { type Draft, MAX_BYTES, openFile, readsAnew, withSource } from "../src/pages/draft.ts";
import ImportPage from "../src/pages/import.tsx";
import { createImporter, type Outcome } from "../src/pages/importer.ts";
import { DraftEditor, FilePicker, Page, PastImports, Result } from "../src/pages/view.tsx";
import { BANK, bytes, keeper, SETUP, start } from "./helpers.ts";

const en = JSON.parse(readFileSync(new URL("../locales/en.json", import.meta.url), "utf8")) as Strings;
const t = translator("csv", { csv: [en], mapping: mappingStrings("en"), expenses: [{ no: "not this one" }] });
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => (error as Refused).key,
  );

const bank = (): Draft => {
  const draft = openFile("january.csv", bytes(BANK), SETUP);
  if (typeof draft === "string") throw new Error(draft);
  return { ...draft, name: "Bank", mapping: { ...draft.mapping, flip: true, onlyPositive: true } };
};

describe("a file", () => {
  it("is read, imported, recognised the second time, and undone", async () => {
    const { kept, provider } = keeper();
    const { fetch } = await start({ "expenses.ingest@1": provider });
    const draft = bank();
    const { rows } = mapTable(draft.table, draft.mapping, 2);
    const progress = vi.fn();
    const first = await importRows(fetch, { ...draft, rows }, progress);
    // Two equal rows are two; the salary is no expense; the refused one says where it is.
    expect(first).toEqual({
      inserted: 2,
      updated: 0,
      unchanged: 0,
      rejected: [{ line: 6, reason: "expenses:no" }],
    });
    expect(progress).toHaveBeenLastCalledWith(3);
    const { sources, setup } = await load(fetch);
    const next = withSource(bank(), sources[0] ?? null, setup);
    expect(readsAnew(next)).toBe(false);
    const again = await importRows(fetch, { ...next, id: next.source?.id as number, rows }, progress);
    expect(again).toMatchObject({ inserted: 0, unchanged: 2 });
    expect(await undo(fetch, 1)).toEqual({ deleted: 2 });
    expect(kept.get("csv:Bank")?.size).toBe(0);
    expect(await refusal(release(fetch, 1))).toBe("csv:errors.gone");
  });

  it("is not read when it is no text, too big or without rows", () => {
    const open = (data: Uint8Array) => openFile("a.csv", data, SETUP);
    expect(open(bytes("PK..."))).toBe("csv:errors.workbook");
    expect(open(new Uint8Array(MAX_BYTES + 1))).toBe("csv:errors.tooBig");
    expect(open(bytes("Date;Amount"))).toBe("csv:errors.empty");
  });

  it("continues an import wherever its header is, and warns when it would be read another way", () => {
    const { mapping } = bank();
    const source = { id: 1, name: "Bank", mapping, fileName: "", importedAt: "2030-01-01T00:00:00.000Z", rowCount: 1 };
    const later = openFile("february.csv", bytes(`Extra line\n${BANK}`), SETUP) as Draft;
    const next = withSource(later, source, SETUP);
    expect(next.mapping).toEqual({ ...mapping, headerRow: 3 });
    expect(readsAnew(next)).toBe(false);
    expect(readsAnew({ ...next, mapping: { ...next.mapping, flip: false } })).toBe(true);
    expect(readsAnew(later)).toBe(false);
    const other = withSource({ ...later, table: [["A"], ["1"]] }, source, SETUP);
    expect(other.mapping).toMatchObject({ headerRow: 2 });
    expect(withSource(next, null, SETUP)).toMatchObject({ source: null, mapping: { headerRow: 3 } });
  });
});

it("warns about a wide file only when a name changes: a row is its month and its name", () => {
  const draft = openFile("wide.csv", bytes("Title\nMonth;Food;Rent\n2030-01;1;2"), SETUP) as Draft;
  const mapping = draft.mapping as WideMapping;
  expect(mapping.shape).toBe("wide");
  const source = { id: 1, name: "W", mapping, fileName: "", importedAt: "2030-01-01T00:00:00.000Z", rowCount: 1 };
  const later = openFile("later.csv", bytes("Month;Food;Rent;Fun\n2030-01;1;2;3"), SETUP) as Draft;
  const next = withSource(later, source, SETUP);
  expect(next.mapping).toMatchObject({ headerRow: 1 });
  expect(readsAnew(next)).toBe(false);
  const columns = { ...mapping.columns, Fun: { name: "Fun" } };
  expect(readsAnew({ ...next, mapping: { ...mapping, columns } })).toBe(false);
  expect(readsAnew({ ...next, mapping: { ...mapping, columns: { ...columns, Food: { name: "Meals" } } } })).toBe(true);
  expect(readsAnew({ ...next, mapping: bank().mapping })).toBe(true);

  const { month, notation, columns: labels } = mapping;
  const block = { shape: "block", dataset: "expenses", month, notation, columns: labels } as const;
  const again = withSource(later, { ...source, mapping: block }, SETUP);
  expect(again.mapping).toEqual(block);
  expect(readsAnew(again)).toBe(false);
});

describe("the importer", () => {
  const file = (text: string, name = "bank.csv") => ({ name, arrayBuffer: async () => bytes(text).buffer });
  const page = (importer: ReturnType<typeof createImporter>) =>
    renderToStaticMarkup(<Page {...{ importer, state: importer.state(), language: "en", t }} />);

  it("goes from a file to its rows, and back", async () => {
    const { kept, provider } = keeper();
    const importer = createImporter((await start({ "expenses.ingest@1": provider })).fetch);
    const steps = vi.fn();
    const stop = importer.subscribe(steps);
    await importer.open(file(BANK));
    expect(page(importer)).toBe('<div aria-busy="true"></div>');
    await importer.start();
    await importer.open(file(BANK));
    const { draft } = importer.state();
    if (!draft) throw new Error("no draft");
    importer.change({ ...draft, mapping: { ...draft.mapping, flip: true, onlyPositive: true } });
    expect(page(importer)).toContain("How to read bank.csv");
    expect(page(importer).match(/<h1[^>]*>[^<]*/g)).toEqual(['<h1 class="font-display text-2xl">Import a file']);
    await Promise.all([importer.send(), importer.send()]);
    expect(importer.state()).toMatchObject({ draft: null, busy: false, progress: null });
    expect(importer.state().outcome).toMatchObject({ kind: "written", inserted: 2 });
    expect(kept.get("csv:bank")?.size).toBe(2);
    expect(page(importer)).toContain("Rows written: 2.");
    importer.ask({ id: 1, what: "undo" });
    expect(page(importer)).toContain("This deletes every row the import wrote");
    await importer.confirm({ id: 1, what: "undo" });
    expect(importer.state()).toMatchObject({ asked: null, sources: [], outcome: { kind: "undone", deleted: 2 } });
    stop();
    const heard = steps.mock.calls.length;
    await importer.confirm({ id: 1, what: "release" });
    expect(importer.state().outcome).toEqual({ kind: "refused", key: "csv:errors.gone" });
    expect(steps.mock.calls.length).toBe(heard);
  });

  it("keeps the file when it could not be sent, and lets go of it with the import it was for", async () => {
    const { provider } = keeper();
    const importer = createImporter((await start({ "expenses.ingest@1": provider })).fetch);
    await importer.start();
    await importer.send();
    importer.change({ ...bank(), name: "" });
    await importer.send();
    expect(importer.state()).toMatchObject({ outcome: { key: "csv:errors.name" }, draft: { fileName: "january.csv" } });
    importer.change(bank());
    await importer.send();
    const { sources } = importer.state();
    importer.change(withSource(bank(), sources[0] ?? null, SETUP));
    await importer.confirm({ id: 1, what: "release" });
    expect(importer.state()).toMatchObject({ draft: null, outcome: { kind: "released", released: 2 } });
    await importer.open(file("PK"));
    expect(importer.state().outcome).toEqual({ kind: "refused", key: "csv:errors.workbook" });
  });

  it("says when nothing keeps the data, and when nobody answers", async () => {
    const none = createImporter((await start({})).fetch);
    await none.start();
    expect(page(none)).toContain("No plugin of this instance");
    const offline = createImporter(() => Promise.reject(new Error("offline")));
    await offline.start();
    expect(page(offline)).toContain("The server did not answer");
  });
});

describe("the requests", () => {
  const rows = (count: number, text = ""): MappedRow[] =>
    Array.from({ length: count }, (_, i) => ({ externalId: `${i}`, line: i, values: { description: text } }));

  it("carry at most 5000 rows and well under a megabyte", () => {
    expect(batches(rows(12_000)).map((batch) => batch.length)).toEqual([5000, 5000, 2000]);
    const wide = batches(rows(1000, "è".repeat(1000)));
    expect(wide.flat()).toHaveLength(1000);
    for (const batch of wide) expect(bytes(JSON.stringify({ rows: batch })).length).toBeLessThan(1024 * 1024);
    expect(batches([])).toEqual([]);
  });

  it("say why they failed", async () => {
    const offline: Fetch = () => Promise.reject(new Error("offline"));
    expect(await refusal(undo(offline, 1))).toBe("csv:errors.offline");
    const broken: Fetch = async () => new Response("<html>", { status: 502 });
    expect(await refusal(load(broken))).toBe("csv:errors.failed");
    const refused: Fetch = async () =>
      Response.json({ error: { fields: { name: "csv:errors.name" } } }, { status: 422 });
    expect(await refusal(undo(refused, 1))).toBe("csv:errors.name");
    expect(new Refused("x").message).toBe("x");
  });
});

/** Every host element of a tree of components without hooks, with its props. */
type Props = Record<string, unknown> & { children?: ReactNode };
function elements(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Props>(node)) return [];
  const { type, props } = node;
  if (typeof type === "function" && /^(Card|PastImports|DraftEditor)$/.test(type.name))
    return elements((type as (props: unknown) => ReactNode)(props));
  return [node, ...(typeof props.children === "function" ? [] : elements(props.children))];
}
const button = (tree: ReactNode, text: string) =>
  elements(tree).find(({ type, props }) => type === "button" && props.children === text)?.props as {
    disabled: boolean;
    onClick(): void;
  };

describe("the page", () => {
  const source = {
    id: 7,
    name: "Card",
    mapping: bank().mapping,
    fileName: "c.csv",
    importedAt: "2030-01-02T10:00:00.000Z",
    rowCount: 4,
  };
  const editor = (draft: Draft, more: object = {}) => {
    const actions = { onChange: vi.fn(), onImport: vi.fn() };
    const tree = (
      <DraftEditor
        {...{ draft, setup: SETUP, sources: [source], language: "en", progress: null, t, ...actions, ...more }}
      />
    );
    return { tree, html: renderToStaticMarkup(tree), ...actions };
  };

  it("waits for its words", () => {
    expect(renderToStaticMarkup(<ImportPage />)).toBe('<div aria-busy="true"></div>');
  });

  it("shows how the file is read, and imports what the preview shows", () => {
    const { tree, html, onImport, onChange } = editor(bank());
    expect(html).toContain("How to read january.csv");
    expect(html).toContain('value="Bank"');
    expect(html).toContain("Preview, amounts in EUR");
    button(tree, "Import rows (3)").onClick();
    expect(onImport).toHaveBeenCalledOnce();
    const into = elements(tree).find(({ props }) => props.label === "Add to")?.props as { onChange(id: string): void };
    into.onChange("7");
    expect(onChange.mock.lastCall?.[0].source).toBe(source);
    into.onChange("");
    expect(onChange.mock.lastCall?.[0].source).toBeNull();
  });

  it("does not import without a name, without columns, or twice at once", () => {
    expect(button(editor({ ...bank(), name: " " }).tree, "Import rows (3)").disabled).toBe(true);
    const sending = editor(bank(), { progress: { sent: 1, total: 3 } });
    expect(button(sending.tree, "Import rows (3)").disabled).toBe(true);
    expect(sending.html).toContain("Sent 1 of 3.");
    const { mapping } = bank();
    expect(editor({ ...bank(), mapping: { ...mapping, fields: {} } as Mapping }).html).not.toContain("Preview");
  });

  it("warns when a continued import reads its files another way", () => {
    const { html } = editor({ ...bank(), source, mapping: { ...source.mapping, flip: false } });
    expect(html).toContain("could come in a second time");
    expect(html).not.toContain("Name of the import");
  });

  it("asks before it undoes an import or hands it over", () => {
    const onAsk = vi.fn();
    const onConfirm = vi.fn();
    const past = (asked: { id: number; what: "undo" | "release" } | null) => (
      <PastImports {...{ sources: [source], setup: SETUP, language: "en", busy: false, t, asked, onAsk, onConfirm }} />
    );
    expect(renderToStaticMarkup(past(null))).toContain("Expenses. Rows written: 4. Last file: c.csv, 02/01/2030.");
    button(past(null), "Undo the import").onClick();
    expect(onAsk).toHaveBeenLastCalledWith({ id: 7, what: "undo" });
    const asked = { id: 7, what: "release" } as const;
    expect(renderToStaticMarkup(past(asked))).toContain("would then add the rows a second time");
    button(past(asked), "Make the rows mine").onClick();
    expect(onConfirm).toHaveBeenCalledWith(asked);
    button(past(asked), "Keep it as it is").onClick();
    expect(onAsk).toHaveBeenLastCalledWith(null);
    const none = (
      <PastImports {...{ sources: [], setup: SETUP, language: "en", asked: null, busy: false, t, onAsk, onConfirm }} />
    );
    expect(renderToStaticMarkup(none)).toContain("Nothing imported yet.");
  });

  it("says how it went", () => {
    const say = (outcome: Outcome) => renderToStaticMarkup(<Result outcome={outcome} t={t} />);
    const rejected = Array.from({ length: 12 }, (_, i) => ({ line: i + 2, reason: "expenses:no" }));
    const written = say({ kind: "written", inserted: 3, updated: 0, unchanged: 1, rejected });
    expect(written).toContain("Added: 3. Updated: 0. Already there: 1.");
    expect(written).toContain("Row 2 was refused: not this one");
    expect(written).toContain("And 2 more.");
    expect(say({ kind: "undone", deleted: 4 })).toContain("Rows deleted: 4.");
    expect(say({ kind: "released", released: 4, dropped: 0 })).not.toContain("Left out");
    expect(say({ kind: "released", released: 4, dropped: 1 })).toContain("already there: 1.");
    expect(say({ kind: "refused", key: "csv:errors.empty" })).toContain("no rows below");
  });

  it("takes the file chosen, and lets the same one be chosen again", () => {
    const onFile = vi.fn();
    const picker = FilePicker({ t, busy: false, onFile }) as ReactElement<{
      children(id: string): ReactElement<Props>;
    }>;
    const { onChange } = picker.props.children("x").props as { onChange(event: object): void };
    const currentTarget = { files: ["the file"], value: "a.csv" };
    onChange({ currentTarget });
    expect(onFile).toHaveBeenCalledWith("the file");
    expect(currentTarget.value).toBe("");
    onChange({ currentTarget: { files: [] } });
    expect(onFile).toHaveBeenCalledOnce();
  });
});
