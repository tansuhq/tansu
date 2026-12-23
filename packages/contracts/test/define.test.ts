import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineContract } from "../src/define.ts";

const method = { input: z.object({}), output: z.number() };

describe("defineContract", () => {
  it("returns a frozen definition", () => {
    const contract = defineContract({
      id: "demo-data@1",
      kind: "query",
      cardinality: "single",
      methods: { read: method },
    });
    expect(contract.id).toBe("demo-data@1");
    expect(Object.isFrozen(contract)).toBe(true);
    expect(Object.isFrozen(contract.methods)).toBe(true);
    expect(
      defineContract({
        id: "demo.ingest@2",
        kind: "ingestion",
        cardinality: "single",
        methods: { ingest: method, release: method },
      }).kind,
    ).toBe("ingestion");
  });

  it.each([
    [{ id: "demo-data", kind: "query", cardinality: "single", methods: { read: method } }, /not name@major/],
    [{ id: "demo@1", kind: "event", cardinality: "single", methods: { read: method } }, /unknown kind/],
    [{ id: "demo@1", kind: "query", cardinality: "many", methods: { read: method } }, /unknown cardinality/],
    [
      { id: "demo@1", kind: "query", cardinality: "single", priority: true, methods: { read: method } },
      /only a multi contract/,
    ],
    [{ id: "demo@1", kind: "query", cardinality: "single", methods: {} }, /at least one method/],
    [{ id: "demo@1", kind: "query", cardinality: "single", methods: { Read: method } }, /camelCase/],
    [
      { id: "demo@1", kind: "query", cardinality: "single", methods: { read: { input: {}, output: method.output } } },
      /zod input and output/,
    ],
    [
      { id: "demo.ingest@1", kind: "ingestion", cardinality: "single", methods: { push: method } },
      /two methods, ingest and release/,
    ],
  ])("rejects %o", (definition, error) => {
    expect(() => defineContract(definition as never)).toThrow(error);
  });
});
