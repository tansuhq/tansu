import { defineContract } from "@tansuhq/contracts";
import type { PluginManifest } from "@tansuhq/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ContractBroker, ContractError } from "../src/plugins/contracts.ts";

const counter = defineContract({
  id: "counter@1",
  kind: "query",
  cardinality: "single",
  methods: { count: { input: z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }), output: z.number().int() } },
});
const balances = defineContract({
  id: "balances@1",
  kind: "query",
  cardinality: "multi",
  methods: { list: { input: z.object({}), output: z.array(z.number().int()) } },
});
const ingest = defineContract({
  id: "counter.ingest@1",
  kind: "ingestion",
  cardinality: "single",
  methods: {
    ingest: { input: z.array(z.number()), output: z.object({ inserted: z.number() }) },
    release: { input: z.object({ source: z.string() }), output: z.object({ released: z.number() }) },
  },
});
const quotes = defineContract({
  id: "quotes@1",
  kind: "query",
  cardinality: "multi",
  priority: true,
  methods: { latest: { input: z.object({ name: z.string().min(1) }), output: z.number().nullable() } },
});
const registry = new Map([counter, balances, ingest, quotes].map((c) => [c.id, c]));

const manifest = (provides: string[] = [], requires: string[] = [], optional: string[] = []) =>
  ({ manifest: 1, id: "x", kind: "domain", runtimes: ["node"], provides, requires, optional }) as PluginManifest;

function broker() {
  const lines: Record<string, unknown>[] = [];
  return { broker: new ContractBroker(registry, (line) => lines.push(JSON.parse(line))), lines };
}

const provider = (id: string, source: "standard" | "installed", provides: string[]) => ({
  id,
  source,
  manifest: manifest(provides),
});

describe("register", () => {
  it("accepts a provider for a contract in its manifest", () => {
    const { broker: b } = broker();
    b.register(provider("a", "standard", ["counter@1"]), "counter@1", { count: () => 1 }, "provide");
    b.register(
      provider("a", "standard", ["counter.ingest@1"]),
      "counter.ingest@1",
      { ingest: () => ({ inserted: 0 }), release: () => ({ released: 0 }) },
      "ingest",
    );
    expect(b.providers("counter@1").map((p) => p.pluginId)).toEqual(["a"]);
    expect(b.providers("nothing@1")).toEqual([]);
  });

  it.each<[string, () => void, RegExp]>([
    [
      "not in provides",
      () => broker().broker.register(provider("a", "standard", []), "counter@1", { count() {} }, "provide"),
      /not in the manifest's provides/,
    ],
    [
      "unknown contract",
      () => broker().broker.register(provider("a", "standard", ["other@1"]), "other@1", {}, "provide"),
      /not a contract this core knows/,
    ],
    [
      "a single contract it also reads",
      () => {
        const plugin = { ...provider("a", "standard", []), manifest: manifest(["counter@1"], [], ["counter@1"]) };
        broker().broker.register(plugin, "counter@1", { count: () => 1 }, "provide");
      },
      /single provider: it cannot be in both provides and optional/,
    ],
    [
      "ingest through provide",
      () =>
        broker().broker.register(
          provider("a", "standard", ["counter.ingest@1"]),
          "counter.ingest@1",
          { ingest() {} },
          "provide",
        ),
      /use api\.ingest/,
    ],
    [
      "query through ingest",
      () => broker().broker.register(provider("a", "standard", ["counter@1"]), "counter@1", () => 1, "ingest"),
      /use api\.provide/,
    ],
    [
      "a missing method",
      () => broker().broker.register(provider("a", "standard", ["counter@1"]), "counter@1", {}, "provide"),
      /method count is missing/,
    ],
    [
      "not an object",
      () => broker().broker.register(provider("a", "standard", ["counter@1"]), "counter@1", null, "provide"),
      /not an object/,
    ],
  ])("refuses %s", (_name, act, error) => {
    expect(act).toThrow(error);
  });

  it("refuses the same contract twice from one plugin", () => {
    const { broker: b } = broker();
    const p = provider("a", "standard", ["counter@1"]);
    b.register(p, "counter@1", { count: () => 1 }, "provide");
    expect(() => b.register(p, "counter@1", { count: () => 1 }, "provide")).toThrow(/provided twice/);
  });
});

describe("resolution and clients", () => {
  const consumer = { id: "c", manifest: manifest([], ["counter@1", "balances@1"], ["counter.ingest@1"]) };

  it("uses the only provider of a single contract", async () => {
    const { broker: b } = broker();
    b.register(provider("a", "installed", ["counter@1"]), "counter@1", { count: () => 7 }, "provide");
    b.resolve();
    const client = b.client(consumer, "counter@1") as { count: (i: unknown) => Promise<number> };
    expect(await client.count({ month: "2026-01" })).toBe(7);
    expect(b.warnings).toEqual([]);
  });

  it("takes the admin's pick, or else the first standard provider by id with a warning", async () => {
    const setup = () => {
      const { broker: b, lines } = broker();
      for (const [id, source, n] of [
        ["zeta", "standard", 1],
        ["alpha", "installed", 2],
        ["beta", "standard", 3],
      ] as const)
        b.register(provider(id, source, ["counter@1"]), "counter@1", { count: () => n }, "provide");
      return { b, lines };
    };
    const picked = setup().b;
    picked.resolve({ single: { "counter@1": "alpha" } });
    expect(
      await (picked.client(consumer, "counter@1") as { count: (i: unknown) => Promise<number> }).count({
        month: "2026-01",
      }),
    ).toBe(2);
    expect(picked.warnings).toEqual([]);

    const { b, lines } = setup();
    b.resolve({ single: { "counter@1": "gone" } });
    expect(
      await (b.client(consumer, "counter@1") as { count: (i: unknown) => Promise<number> }).count({ month: "2026-01" }),
    ).toBe(3);
    expect(b.warnings).toEqual(["counter@1 has 3 providers (beta, zeta, alpha) and no admin choice; using beta"]);
    expect(lines[0]).toMatchObject({ level: "warn", contract: "counter@1" });
  });

  it("calls every provider of a multi contract in priority order", async () => {
    const setup = () => {
      const { broker: b } = broker();
      for (const [id, source] of [
        ["b", "installed"],
        ["a", "installed"],
        ["s", "standard"],
      ] as const)
        b.register(provider(id, source, ["balances@1"]), "balances@1", { list: () => [id.length] }, "provide");
      return b;
    };
    const order = async (b: ContractBroker) =>
      (
        (await (b.client(consumer, "balances@1") as { list: (i: unknown) => Promise<{ provider: string }[]> }).list(
          {},
        )) ?? []
      ).map((r) => r.provider);
    const byDefault = setup();
    byDefault.resolve();
    expect(await order(byDefault)).toEqual(["s", "a", "b"]);
    const chosen = setup();
    chosen.resolve({ order: { "balances@1": ["b"] } });
    expect(await order(chosen)).toEqual(["b", "s", "a"]);
    const result = await (byDefault.client(consumer, "balances@1") as { list: (i: unknown) => Promise<unknown> }).list(
      {},
    );
    expect(result).toEqual([
      { provider: "s", result: [1] },
      { provider: "a", result: [1] },
      { provider: "b", result: [1] },
    ]);
  });

  it("asks the providers of a contract with a priority in turn, in an order that can change", async () => {
    const { broker: b, lines } = broker();
    const answers: Record<string, () => number | null> = { a: () => null, b: () => 2, c: () => 3 };
    for (const id of Object.keys(answers))
      b.register(provider(id, "standard", ["quotes@1"]), "quotes@1", { latest: () => answers[id]?.() }, "provide");
    const heard: unknown[] = [];
    b.listen("c", (event) => heard.push(event));
    expect(b.priorities()).toEqual([]);
    // A plugin no longer there keeps no place.
    b.resolve({ order: { "quotes@1": ["gone", "a"] } });
    expect(b.priorities()).toEqual([{ contract: "quotes@1", providers: ["a", "b", "c"] }]);
    const reader = { id: "r", manifest: manifest([], [], ["quotes@1"]) };
    const client = b.client(reader, "quotes@1") as { latest: (i: unknown) => Promise<unknown> };
    const latest = () => client.latest({ name: "x" });
    expect(await latest()).toEqual({ provider: "b", result: 2 });

    b.reorder("quotes@1", ["c", "b", "a"]);
    expect(await latest()).toEqual({ provider: "c", result: 3 });
    expect(heard).toEqual([{ contractId: "quotes@1" }]);

    answers.c = () => {
      throw new Error("down");
    };
    expect(await latest()).toEqual({ provider: "b", result: 2 });
    expect(lines).toMatchObject([{ message: "contract provider failed", plugin: "c" }]);
    answers.b = () => null;
    await expect(latest()).rejects.toMatchObject({ code: "provider_failed" });
    answers.c = () => null;
    expect(await latest()).toBeNull();
    await expect(client.latest({ name: "" })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("returns null for a missing optional contract and refuses undeclared ones", () => {
    const { broker: b } = broker();
    b.resolve();
    expect(b.client(consumer, "counter.ingest@1")).toBeNull();
    expect(() => b.client(consumer, "other@1")).toThrow(/not in the manifest's requires or optional/);
  });

  it("refuses clients before resolution", () => {
    expect(() => broker().broker.client(consumer, "counter@1")).toThrow(/resolved after every plugin's setup/);
  });

  it("validates input before the provider runs and output before the consumer sees it", async () => {
    const { broker: b, lines } = broker();
    const seen: unknown[] = [];
    let output: unknown = 3;
    b.register(
      provider("a", "standard", ["counter@1"]),
      "counter@1",
      {
        count: (input: unknown) => {
          seen.push(input);
          return output;
        },
      },
      "provide",
    );
    b.resolve();
    const client = b.client(consumer, "counter@1") as { count: (i: unknown) => Promise<number> };

    await expect(client.count({ month: "January" })).rejects.toMatchObject({ code: "invalid_input" });
    expect(seen).toEqual([]);

    output = 1.5;
    const error = await client.count({ month: "2026-01" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ContractError);
    expect(error).toMatchObject({
      code: "invalid_output",
      message: "counter@1.count: the provider a returned invalid output",
    });
    expect(lines).toEqual([
      {
        level: "error",
        message: "contract provider returned invalid output",
        plugin: "a",
        contract: "counter@1",
        method: "count",
        paths: ["(root)"],
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain("1.5");
  });

  it("wraps a provider's exception and logs it against the provider", async () => {
    const { broker: b, lines } = broker();
    b.register(
      provider("a", "standard", ["counter@1"]),
      "counter@1",
      {
        count: () => {
          throw new TypeError("secret detail");
        },
      },
      "provide",
    );
    b.resolve();
    const client = b.client(consumer, "counter@1") as { count: (i: unknown) => Promise<number> };
    await expect(client.count({ month: "2026-01" })).rejects.toMatchObject({ code: "provider_failed" });
    expect(lines[0]).toMatchObject({ plugin: "a", error: "TypeError" });
    expect(JSON.stringify(lines)).not.toContain("secret detail");
  });

  it("forgets a disabled plugin's providers and listeners", () => {
    const { broker: b } = broker();
    b.register(provider("a", "standard", ["counter@1"]), "counter@1", { count: () => 1 }, "provide");
    b.listen("a", () => {});
    b.forget("a");
    expect(b.providers("counter@1")).toEqual([]);
  });
});

describe("contract.changed", () => {
  const emitter = { id: "a", manifest: manifest(["counter@1"]) };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("reaches every listener with only the id and the months, after emit returns", async () => {
    const { broker: b } = broker();
    const got: unknown[] = [];
    b.listen("x", (event) => void got.push(event));
    b.listen("y", (event) => void got.push(event));
    b.resolve();
    b.emit(emitter, { contractId: "counter@1", months: ["2026-01"], data: [1, 2] } as never);
    expect(got).toEqual([]);
    await flush();
    expect(got).toEqual([
      { contractId: "counter@1", months: ["2026-01"] },
      { contractId: "counter@1", months: ["2026-01"] },
    ]);
    expect(Object.isFrozen(got[0])).toBe(true);
    b.emit(emitter, { contractId: "counter@1" });
    await flush();
    expect(got[2]).toEqual({ contractId: "counter@1" });
  });

  it("logs a throwing or rejecting listener without stopping the others", async () => {
    const { broker: b, lines } = broker();
    const got: string[] = [];
    b.listen("bad", () => {
      throw new Error("listener secret");
    });
    b.listen("async-bad", async () => {
      throw new RangeError("x");
    });
    b.listen("good", () => void got.push("good"));
    b.resolve();
    expect(() => b.emit(emitter, { contractId: "counter@1" })).not.toThrow();
    await flush();
    expect(got).toEqual(["good"]);
    expect(lines.map((l) => [l.plugin, l.error])).toEqual([
      ["bad", "Error"],
      ["async-bad", "RangeError"],
    ]);
    expect(JSON.stringify(lines)).not.toContain("listener secret");
  });

  it("refuses a contract the plugin does not provide, bad months, and emitting before resolution", () => {
    const { broker: b } = broker();
    expect(() => b.emit(emitter, { contractId: "counter@1" })).toThrow(/after every plugin's setup/);
    b.resolve();
    expect(() => b.emit(emitter, { contractId: "balances@1" })).toThrow(/contracts it provides, not balances@1/);
    expect(() => b.emit(emitter, { contractId: "counter@1", months: ["2026-13"] })).toThrow(/YYYY-MM/);
    expect(() => b.emit(emitter, { contractId: "counter@1", months: "2026-01" as never })).toThrow(/YYYY-MM/);
  });
});
