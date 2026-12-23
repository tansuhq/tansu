import type { TableSpec } from "@tansuhq/ui/spec";
import { describe, expect, it } from "vitest";
import {
  appendRows,
  ariaSort,
  cellText,
  type Later,
  nextSort,
  pageArrived,
  type Row,
  rowAction,
  sortRows,
  tableState,
  tableUrl,
} from "../src/blocks/table.ts";

const options = { numberLocale: "it-IT", currency: "EUR", currencyExponent: 2, language: "en" };
const t = (key: string) => `[${key}]`;
const collator = new Intl.Collator("en");

describe("nextSort", () => {
  it("flips the same column and starts another one ascending", () => {
    expect(nextSort(null, "date")).toEqual({ field: "date", direction: "asc" });
    expect(nextSort({ field: "date", direction: "asc" }, "date")).toEqual({ field: "date", direction: "desc" });
    expect(nextSort({ field: "date", direction: "desc" }, "date")).toEqual({ field: "date", direction: "asc" });
    expect(nextSort({ field: "date", direction: "desc" }, "amount")).toEqual({ field: "amount", direction: "asc" });
  });
});

describe("sortRows", () => {
  const rows: Row[] = [
    { id: 1, amount: 10, name: "beta" },
    { id: 2, amount: null, name: "Alpha" },
    { id: 3, amount: 2, name: "gamma" },
    { id: 4, amount: 10, name: undefined },
    { id: 5, name: "alpha" },
  ];
  const ids = (list: Row[]) => list.map((row) => row.id);

  it("leaves the order alone without a sort, and returns a new array", () => {
    const sorted = sortRows(rows, null, collator);
    expect(ids(sorted)).toEqual([1, 2, 3, 4, 5]);
    expect(sorted).not.toBe(rows);
  });

  it("compares numbers as numbers, keeps ties in order and puts missing values last both ways", () => {
    expect(ids(sortRows(rows, { field: "amount", direction: "asc" }, collator))).toEqual([3, 1, 4, 2, 5]);
    expect(ids(sortRows(rows, { field: "amount", direction: "desc" }, collator))).toEqual([1, 4, 3, 2, 5]);
  });

  it("compares text through the collator", () => {
    expect(ids(sortRows(rows, { field: "name", direction: "asc" }, collator))).toEqual([5, 2, 1, 3, 4]);
    expect(ids(sortRows(rows, { field: "name", direction: "desc" }, collator))).toEqual([3, 1, 2, 5, 4]);
  });
});

describe("tableUrl", () => {
  const spec: Pick<TableSpec, "data" | "paging"> = {
    data: { path: "entries", params: { from: { filter: "period.from" }, limit: 5, cursor: "x", kind: "all" } },
  };

  it("uses the binding alone without cursor paging", () => {
    expect(tableUrl("ledger", spec, { field: "date", direction: "desc" }, null, { "period.from": "2026-01" })).toBe(
      "/api/p/ledger/entries?cursor=x&from=2026-01&kind=all&limit=5",
    );
  });

  it("adds limit, cursor and the sort with cursor paging, over params of the same name", () => {
    const cursor = { ...spec, paging: "cursor" as const };
    expect(tableUrl("ledger", cursor, null, null)).toBe("/api/p/ledger/entries?kind=all&limit=50");
    expect(tableUrl("ledger", cursor, { field: "amount", direction: "desc" }, "c 2")).toBe(
      "/api/p/ledger/entries?cursor=c+2&direction=desc&kind=all&limit=50&sort=amount",
    );
    expect(spec.data.params).toEqual({ from: { filter: "period.from" }, limit: 5, cursor: "x", kind: "all" });
    expect(tableUrl("ledger", { paging: "cursor", data: { path: "entries" } }, null, null)).toBe(
      "/api/p/ledger/entries?limit=50",
    );
  });
});

describe("appendRows", () => {
  it("adds a later page's rows, skipping ids already shown", () => {
    expect(appendRows([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 3 }])).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
  });
});

describe("cellText", () => {
  it("formats with the column's format and decimals", () => {
    expect(cellText({ field: "a", label: "x:a", format: "money" }, 123456, options, t)).toMatch(/^1234,56\s€$/);
    expect(cellText({ field: "a", label: "x:a", format: "number", decimals: 2 }, 3, options, t)).toBe("3,00");
    expect(cellText({ field: "a", label: "x:a", format: "date" }, "2026-03-12", options, t)).toBe("12/03/2026");
  });

  it("shows a value by the name the column gives it, and another as it is", () => {
    const kind = { field: "kind", label: "x:kind", values: [{ value: "work", label: "x:kinds.work" }] };
    expect(cellText(kind, "work", options, t)).toBe("[x:kinds.work]");
    expect(cellText(kind, "hobby", options, t)).toBe("hobby");
    expect(cellText(kind, null, options, t)).toBe("—");
  });

  it("shows plain values as text, and a dash for missing, unreadable or nested values", () => {
    const plain = { field: "a", label: "x:a" };
    expect(cellText(plain, "<b>Shop</b>", options, t)).toBe("<b>Shop</b>");
    expect(cellText(plain, 7, options, t)).toBe("7");
    expect(cellText(plain, true, options, t)).toBe("[blocks.table.yes]");
    for (const value of [null, undefined, { a: 1 }, [1]]) expect(cellText(plain, value, options, t)).toBe("—");
    expect(cellText({ ...plain, format: "money" }, 1.5, options, t)).toBe("—");
    expect(cellText({ ...plain, format: "date" }, "yesterday", options, t)).toBe("—");
  });
});

describe("ariaSort", () => {
  it("marks only the sorted column", () => {
    expect(ariaSort({ field: "a", direction: "asc" }, "a")).toBe("ascending");
    expect(ariaSort({ field: "a", direction: "desc" }, "a")).toBe("descending");
    expect(ariaSort({ field: "a", direction: "desc" }, "b")).toBeUndefined();
    expect(ariaSort(null, "a")).toBeUndefined();
  });
});

describe("tableState", () => {
  const url = "/api/p/ledger/entries?limit=50";
  const first = {
    state: "ready" as const,
    data: {
      rows: [
        { id: 2, n: 2 },
        { id: 1, n: 1 },
      ],
      nextCursor: "c1",
    },
  };
  const later: Later = {
    from: url,
    rows: [{ id: 2 }, { id: 1 }, { id: 3 }],
    cursor: null,
    loading: false,
    failed: false,
  };

  it("passes the first page's other states through", () => {
    expect(tableState({ paging: "cursor" }, url, { state: "loading" }, null, null, collator)).toEqual({
      view: { state: "loading" },
    });
    expect(tableState({}, url, { state: "empty" }, null, null, collator)).toEqual({ view: { state: "empty" } });
  });

  it("sorts every row itself without cursor paging, and offers no more", () => {
    expect(tableState({}, url, first, later, { field: "n", direction: "asc" }, collator)).toEqual({
      view: {
        state: "ready",
        data: [
          { id: 1, n: 1 },
          { id: 2, n: 2 },
        ],
      },
    });
  });

  it("with cursor paging, keeps the server's order and offers the next page", () => {
    expect(tableState({ paging: "cursor" }, url, first, null, { field: "n", direction: "asc" }, collator)).toEqual({
      view: { state: "ready", data: first.data.rows },
      more: { cursor: "c1", rows: first.data.rows, loading: false, failed: false },
    });
  });

  it("shows the later pages of the same first page, and ignores another's", () => {
    expect(tableState({ paging: "cursor" }, url, first, later, null, collator)).toEqual({
      view: { state: "ready", data: later.rows },
    });
    const loading = { ...later, cursor: "c2", loading: true };
    expect(tableState({ paging: "cursor" }, url, first, loading, null, collator).more).toEqual({
      cursor: "c2",
      rows: later.rows,
      loading: true,
      failed: false,
    });
    expect(tableState({ paging: "cursor" }, `${url}&sort=n`, first, later, null, collator).view).toEqual({
      state: "ready",
      data: first.data.rows,
    });
    expect(tableState({ paging: "cursor" }, null, first, later, null, collator).more?.cursor).toBe("c1");
  });
});

describe("pageArrived", () => {
  const asked: Later = { from: "/u", rows: [{ id: 1 }], cursor: "c1", loading: true, failed: false };

  it("appends the page and takes its cursor", () => {
    expect(pageArrived(asked, { status: "done", body: { rows: [{ id: 1 }, { id: 2 }], nextCursor: "c2" } })).toEqual({
      from: "/u",
      rows: [{ id: 1 }, { id: 2 }],
      cursor: "c2",
      loading: false,
      failed: false,
    });
    expect(pageArrived(asked, { status: "done", body: { rows: [] } }).cursor).toBeNull();
  });

  it("marks a failure, and logs a wrong shape", () => {
    const logs: string[] = [];
    const log = (message: string) => logs.push(message);
    expect(pageArrived(asked, { status: "failed" }, log)).toEqual({ ...asked, loading: false, failed: true });
    expect(logs).toEqual([]);
    expect(pageArrived(asked, { status: "done", body: { rows: "no" } }, log)).toEqual({
      ...asked,
      loading: false,
      failed: true,
    });
    expect(logs).toEqual([expect.stringMatching(/^tansu: unexpected response: /)]);
    expect(pageArrived(asked, { status: "loading" })).toBe(asked);
  });
});

describe("rowAction", () => {
  it("offers the table's forms, or nothing, for an ordinary row", () => {
    expect(rowAction({ id: 1 }, true)).toEqual({ kind: "own" });
    expect(rowAction({ id: 1, sourceUrl: null }, true)).toEqual({ kind: "own" });
    expect(rowAction({ id: 1 }, false)).toBeNull();
  });

  it("links a connector's row to its source instead, only over http or https without credentials", () => {
    expect(rowAction({ id: 1, sourceUrl: "https://bank.example/tx/1" }, true)).toEqual({
      kind: "source",
      href: "https://bank.example/tx/1",
    });
    expect(rowAction({ id: 1, sourceUrl: "http://bank.example" }, false)).toEqual({
      kind: "source",
      href: "http://bank.example/",
    });
    for (const sourceUrl of ["https://u:p@bank.example", "https://", "not a url", "Bank:x", "csv:", 5])
      expect(rowAction({ id: 1, sourceUrl }, true)).toBeNull();
  });

  it("asks the connector where its source is, always on this server", () => {
    const href = (sourceUrl: string) => (rowAction({ id: 1, sourceUrl }, true) as { href: string }).href;
    expect(href("google-sheets:Household & co")).toBe("/api/p/google-sheets/source?name=Household+%26+co");
    // What would be a script or a page of its own as an address is only an unknown connector's name.
    for (const odd of ["javascript:alert(1)", "data:text/html,x", "x://evil.example/../../.."])
      expect(new URL(href(odd), "https://tansu.example").href).toMatch(
        /^https:\/\/tansu\.example\/api\/p\/[a-z]+\/source\?name=/,
      );
  });
});

describe("tableUrl with page filters", () => {
  it("gives another first page when a filter changes, which is what restarts the paging", () => {
    const spec: Pick<TableSpec, "data" | "paging"> = {
      data: { path: "rows", params: { from: { filter: "period.from" } } },
      paging: "cursor",
    };
    const first = (filters: Record<string, string>) => tableUrl("ledger", spec, null, null, filters);
    expect(first({ "period.from": "2030-01" })).toContain("from=2030-01");
    expect(first({ "period.from": "2030-01" })).not.toBe(first({ "period.from": "2030-02" }));
    expect(first({})).not.toContain("from=");
  });
});
