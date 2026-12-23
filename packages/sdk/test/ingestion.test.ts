import { describe, expect, it } from "vitest";
import { planBatch } from "../src/index.ts";

type Values = { month: string; amount: number; note: string | null };
const stored = (id: number, externalId: string, more: Partial<Values> = {}) => ({
  ...{ id, version: id + 10, externalId, connector: "csv:home", month: "2030-02", amount: 5, note: null },
  ...more,
});
const row = (externalId: string, more: Partial<Values> = {}) => ({
  ...{ externalId, month: "2030-02", amount: 5, note: null },
  ...more,
});
const plan = (
  rows: ReturnType<typeof row>[],
  before: ReturnType<typeof stored>[],
  { mode = "snapshot", scope, rejected = [] }: Partial<Parameters<typeof planBatch>[0]> & { rejected?: string[] } = {},
) =>
  planBatch(
    {
      mode,
      ...(scope ? { scope } : {}),
      rows: [...rows, ...rejected.map((externalId) => ({ externalId }))],
    },
    rows,
    before,
    ({ externalId: _id, ...values }): Values => values,
    ({ month }) => month,
  );

describe("planBatch", () => {
  it("adds what is new, rewrites what differs in any column and leaves the rest", () => {
    const before = [stored(1, "a"), stored(2, "b", { month: "2030-04" }), stored(3, "c")];
    const rows = [row("a"), row("b", { month: "2030-03" }), row("c", { note: "x" }), row("d", { month: "2030-01" })];
    expect(plan(rows, before)).toEqual({
      added: [row("d", { month: "2030-01" })],
      changed: [
        { id: 2, version: 12, values: { month: "2030-03", amount: 5, note: null } },
        { id: 3, version: 13, values: { month: "2030-02", amount: 5, note: "x" } },
      ],
      gone: [],
      // The month a row left counts as much as the one it went to.
      months: ["2030-01", "2030-02", "2030-03", "2030-04"],
      counts: { inserted: 1, updated: 2, unchanged: 1, deleted: 0 },
    });
  });

  it("touches no month when nothing changes", () => {
    expect(plan([row("a")], [stored(1, "a")])).toMatchObject({ months: [], counts: { unchanged: 1 } });
  });

  it("deletes what a snapshot no longer has, inside its months, but not a row it rejected", () => {
    const before = [stored(1, "a", { month: "2030-01" }), stored(2, "b"), stored(3, "c"), stored(4, "d")];
    const scope = { from: "2030-02", to: "2030-02" };
    expect(plan([row("d")], before, { scope, rejected: ["c"] })).toMatchObject({
      ...{ gone: [2], months: ["2030-02"], counts: { inserted: 0, updated: 0, unchanged: 1, deleted: 1 } },
    });
    expect(plan([], before).gone).toEqual([1, 2, 3, 4]);
    expect(plan([], before, { mode: "upsert" }).gone).toEqual([]);
  });
});
