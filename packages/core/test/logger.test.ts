import { describe, expect, it } from "vitest";
import { createLogger, isSensitiveKey, logSink, REDACTED, redact } from "../src/logger.ts";
import { createHostApi } from "../src/plugins/host-api.ts";

// Rule 29: logs never carry amounts, descriptions, merchant or account
// names, or secrets. Every value below is synthetic.

const NOW = new Date("2030-01-15T09:30:00.000Z");

/** A transaction as an expenses plugin might hold it. */
const transaction = {
  id: 41,
  date: "2030-01-12",
  amount: 4250,
  amountMinor: 4250,
  currency: "EUR",
  description: "Weekly shop at Harbourside Grocers",
  merchant: "Harbourside Grocers",
  merchantName: "Harbourside Grocers",
  payee: "Harbourside Grocers Ltd",
  account: "Everyday current account",
  accountName: "Everyday current account",
  category: "groceries",
  notes: "bought extra for the weekend",
  splits: [
    { amount: 3000, memo: "food" },
    { amount: 1250, description: "cleaning supplies" },
  ],
  meta: { source: "bank-csv", balanceAfter: 123456, runningTotal: 99999 },
};
const LEAKS = [
  "4250",
  "Harbourside",
  "Everyday",
  "bought extra",
  "3000",
  "1250",
  "cleaning",
  "123456",
  "99999",
  "food",
];

describe("isSensitiveKey", () => {
  it.each([
    "amount",
    "amountMinor",
    "balance",
    "balanceAfter",
    "total",
    "runningTotal",
    "description",
    "note",
    "notes",
    "memo",
    "merchant",
    "merchantName",
    "payee",
    "account",
    "accountId",
    "iban",
    "password",
    "newPassword",
    "token",
    "apiToken",
    "secret",
    "clientSecret",
    "value",
    "price",
    "AMOUNT",
  ])("redacts %s", (key) => {
    expect(isSensitiveKey(key)).toBe(true);
  });

  it.each(["id", "date", "currency", "category", "rows", "plugin", "contract", "months", "durationMs", "status"])(
    "keeps %s",
    (key) => {
      expect(isSensitiveKey(key)).toBe(false);
    },
  );
});

describe("redact", () => {
  it("replaces sensitive fields at any depth, in objects and arrays", () => {
    const safe = JSON.stringify(redact({ transaction, batch: [transaction, { transaction }] }));
    for (const leak of LEAKS) expect(safe).not.toContain(leak);
    expect(safe).toContain('"category":"groceries"');
    expect(safe).toContain('"source":"bank-csv"');
    expect(redact(transaction)).toMatchObject({
      id: 41,
      amount: REDACTED,
      splits: [{ amount: REDACTED }, { amount: REDACTED }],
    });
  });

  it("redacts a whole subtree under a sensitive key", () => {
    expect(redact({ account: { id: 1, name: "Everyday" } })).toEqual({ account: REDACTED });
  });

  it("turns what JSON cannot hold into something safe", () => {
    const cycle: Record<string, unknown> = { id: 1 };
    cycle.self = cycle;
    const error = Object.assign(new TypeError("amount 4250 is not valid for Harbourside"), { code: "E_PARSE" });
    expect(
      redact({
        cycle,
        error,
        when: NOW,
        big: 10n,
        fn: () => 1,
        missing: undefined,
        deep: { a: { b: { c: { d: { e: { f: { g: { h: { i: 1 } } } } } } } } },
      }),
    ).toEqual({
      cycle: { id: 1, self: "[circular]" },
      error: { name: "TypeError", code: "E_PARSE" },
      when: "2030-01-15T09:30:00.000Z",
      big: "10",
      deep: { a: { b: { c: { d: { e: { f: { g: "[truncated]" } } } } } } },
    });
  });

  it("leaves primitives alone", () => {
    expect(redact("plain")).toBe("plain");
    expect(redact(3)).toBe(3);
    expect(redact(null)).toBe(null);
  });
});

describe("createLogger", () => {
  it("writes one JSON line per call with time, level, message and fields", () => {
    const lines: string[] = [];
    const logger = createLogger({ level: "debug", write: (line) => lines.push(line), now: () => NOW });
    logger.info("synced", { rows: 3 });
    expect(lines).toEqual(['{"time":"2030-01-15T09:30:00.000Z","level":"info","message":"synced","rows":3}']);
  });

  it("drops lines below the level", () => {
    const levels: string[] = [];
    const logger = createLogger({ level: "warn", write: (line) => levels.push(JSON.parse(line).level) });
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");
    expect(levels).toEqual(["warn", "error"]);
  });

  it("keeps the base fields of a child and lets no field overwrite time, level or message", () => {
    const lines: Record<string, unknown>[] = [];
    const logger = createLogger({ write: (line) => lines.push(JSON.parse(line)), now: () => NOW }).child({
      plugin: "expenses",
    });
    logger.info("imported", { level: "error", message: "forged", time: "never", rows: 2 });
    expect(lines).toEqual([
      { time: NOW.toISOString(), level: "info", message: "imported", plugin: "expenses", rows: 2 },
    ]);
  });
});

describe("logSink", () => {
  it("filters, stamps and redacts JSON lines from other writers", () => {
    const out: string[] = [];
    const sink = logSink({ level: "info", write: (line) => out.push(line), now: () => NOW });
    sink(JSON.stringify({ level: "debug", message: "noise" }));
    sink(JSON.stringify({ level: "warn", message: "plugin disabled", reason: "x", nested: { payee: "Ltd" } }));
    sink("server: listening on port 7070");
    expect(out.map((line) => JSON.parse(line))).toEqual([
      { time: NOW.toISOString(), level: "warn", message: "plugin disabled", reason: "x", nested: { payee: REDACTED } },
      { time: NOW.toISOString(), level: "info", message: "server: listening on port 7070" },
    ]);
  });

  it("treats an unknown level as info", () => {
    const out: string[] = [];
    logSink({ level: "info", write: (line) => out.push(line) })(JSON.stringify({ level: "loud", message: "m" }));
    expect(JSON.parse(out[0] as string)).toMatchObject({ level: "info", message: "m" });
  });
});

describe("api.logger (rule 29)", () => {
  it("leaks nothing from a synthetic transaction, through the host API and the sink", () => {
    const out: string[] = [];
    const sink = logSink({ level: "debug", write: (line) => out.push(line), now: () => NOW });
    const { api } = createHostApi({
      plugin: { id: "expenses", version: "1.0.0" },
      source: "standard",
      manifest: { manifest: 1, id: "expenses", kind: "domain", runtimes: ["node"] },
      broker: {} as never,
      db: {} as never,
      config: {},
      instance: { baseCurrency: "EUR", currencyExponent: 2, numberLocale: "en-US", timeZone: "UTC", language: "en" },
      now: () => NOW,
      log: sink,
      signal: new AbortController().signal,
    });
    api.logger.info("imported", { transaction, batch: [transaction] });
    api.logger.debug("row", transaction);
    expect(out).toHaveLength(2);
    for (const line of out) for (const leak of LEAKS) expect(line).not.toContain(leak);
    expect(JSON.parse(out[0] as string)).toMatchObject({ plugin: "expenses", level: "info", time: NOW.toISOString() });
  });
});
