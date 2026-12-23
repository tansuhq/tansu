import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { STARTER_CATEGORIES } from "../../plugins/expenses/src/starter-categories.ts";
import { household } from "../demo-data/household.mjs";

const today = "2031-05-17";
const data = household({ today });
const monthOf = (row) => row.date.slice(0, 7);
const isRealDate = (date) => new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;

describe("the synthetic household", () => {
  it("is the same for the same arguments and another for another seed", () => {
    assert.deepEqual(household({ today }), data);
    assert.notDeepEqual(household({ today, seed: "other" }).expenses, data.expenses);
  });

  it("covers 36 months by default, the last one cut at today", () => {
    const months = [...new Set(data.expenses.map(monthOf))];
    assert.equal(months.length, 36);
    assert.equal(months[0], "2028-06");
    assert.equal(months.at(-1), "2031-05");
    assert.ok(data.expenses.every((row) => row.date <= today));
    const full = household({ today: "2031-05-31" }).expenses.filter((row) => monthOf(row) === "2031-05");
    assert.ok(data.expenses.filter((row) => monthOf(row) === "2031-05").length < full.length);
  });

  it("keeps older months as they were when today moves on", () => {
    const later = household({ today: "2031-08-02", months: 39 });
    const older = (rows) => rows.filter((row) => (row.month ?? monthOf(row)) < "2031-05");
    assert.deepEqual(older(later.expenses), older(data.expenses));
    assert.deepEqual(older(later.income), older(data.income));
    assert.deepEqual(older(later.balances), older(data.balances));
    assert.deepEqual(older(later.trades), older(data.trades));
    assert.deepEqual(older(later.prices), older(data.prices));
  });

  it("has rows the ingestion contracts accept", () => {
    for (const row of data.expenses) {
      assert.ok(Number.isSafeInteger(row.amount) && row.amount !== 0, row.externalId);
      assert.ok(isRealDate(row.date), row.date);
      assert.ok(["day", "month"].includes(row.precision));
      if (row.precision === "month") assert.equal(row.date.slice(8), "01");
      assert.ok(row.category.length > 0);
    }
    for (const row of data.income) {
      assert.ok(Number.isSafeInteger(row.amount) && row.amount > 0);
      assert.match(row.month, /^\d{4}-(0[1-9]|1[0-2])$/);
      assert.equal(row.kind, "work");
    }
    for (const row of data.balances) {
      for (const amount of [row.balance, row.costBasis ?? 0]) assert.ok(Number.isSafeInteger(amount) && amount >= 0);
      assert.ok(["cash", "investments", "pension", "property", "vehicle"].includes(row.class));
      assert.equal(typeof row.liquid, "boolean");
    }
    for (const rows of [data.expenses, data.income, data.balances, data.trades])
      assert.equal(new Set(rows.map((row) => row.externalId)).size, rows.length);
  });

  it("trades two holdings, with whole units bought and a price for each day of a purchase", () => {
    assert.deepEqual([...new Set(data.trades.map(({ kind }) => kind))].sort(), ["buy", "dividend"]);
    for (const { kind, quantity, amount, fees, date, instrument } of data.trades) {
      assert.ok(isRealDate(date) && date <= today, date);
      assert.equal(Number.isInteger(quantity) && quantity > 0, kind === "buy");
      assert.ok(Number.isSafeInteger(amount) && amount > 0 && Number.isSafeInteger(fees));
      assert.ok(data.instruments.some(({ symbol }) => symbol === instrument.symbol));
      const priced = data.prices.some((price) => price.date === date && price.symbol === instrument.symbol);
      assert.ok(kind !== "buy" || priced, date);
    }
    const early = household({ today: "2022-01-09" });
    assert.deepEqual([early.instruments.length, early.trades, early.prices], [1, [], []]);
  });

  it("has a refund, month-precision rows, a cost without a merchant and an income gap", () => {
    assert.ok(data.expenses.some((row) => row.amount < 0));
    assert.ok(data.expenses.some((row) => row.precision === "month"));
    assert.ok(data.expenses.some((row) => row.merchant === null));
    const freelance = new Set(data.income.filter((r) => r.source === "Freelance work").map((r) => r.month));
    assert.ok(freelance.has("2030-07") && !freelance.has("2030-08") && freelance.has("2030-09"));
  });

  it("spends in the starter categories, and in every one of them", () => {
    const used = new Set(data.expenses.map((row) => row.category));
    assert.deepEqual([...used].sort(), STARTER_CATEGORIES.map((starter) => starter.en).sort());
  });

  it("owns accounts of several classes, one of them written down every third month", () => {
    const months = (account) => data.balances.filter((row) => row.account === account).map((row) => row.month);
    assert.equal(new Set(data.balances.map((row) => row.class)).size, 5);
    assert.equal(months("Everyday account").length, 36);
    assert.equal(months("Rainy day savings").length, 12);
    // Nothing before someone opened it.
    assert.deepEqual(household({ today: "2019-12-31" }).balances, []);
  });

  it("owes what it borrowed for the car and the cabin, from the month it got them", () => {
    const owed = (today) => household({ today }).loans.map(({ name }) => name);
    assert.deepEqual(owed("2022-04-30"), []);
    assert.deepEqual(owed("2022-05-01"), ["Hatchback loan"]);
    assert.deepEqual(owed(today), ["Hatchback loan", "Cabin mortgage"]);
    for (const [loan, account] of [
      ["Hatchback loan", "Blue hatchback"],
      ["Cabin mortgage", "Cabin by the lake"],
    ]) {
      const { principal, firstMonth } = data.loans.find(({ name }) => name === loan);
      // Bought the month before the first instalment, and for more than was lent.
      const all = household({ today, months: 120 }).balances.filter((row) => row.account === account);
      assert.ok(all[0].month < firstMonth && all[0].balance > principal, loan);
    }
  });

  it("is plausible: seasonal, and spends less than it earns over a year", () => {
    const sum = (rows) => rows.reduce((total, row) => total + row.amount, 0);
    const heating = data.expenses.filter((row) => row.merchant === "Emberline Gas").map((row) => row.date.slice(5, 7));
    assert.deepEqual([...new Set(heating)].sort(), ["01", "02", "03", "11", "12"]);
    const spent = sum(data.expenses.filter((row) => row.date.startsWith("2030")));
    const earned = sum(data.income.filter((row) => row.month.startsWith("2030")));
    assert.ok(spent > earned * 0.6 && spent < earned, `spent ${spent} of ${earned}`);
  });

  it("refuses a date that does not exist and a month count out of range", () => {
    for (const bad of ["2031-02-29", "2031-13-01", "2031-05", "2031-05-00", undefined])
      assert.throws(() => household({ today: bad }), RangeError);
    for (const months of [0, 1.5, 601, Number.NaN]) assert.throws(() => household({ today, months }), RangeError);
  });
});

describe("the demo-data command", () => {
  const cli = fileURLToPath(new URL("../demo-data/cli.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });

  it("prints the household, or writes it with --out", () => {
    assert.deepEqual(JSON.parse(run("--today", today, "--months", "2").stdout), household({ today, months: 2 }));
    const dir = mkdtempSync(join(tmpdir(), "demo-data-"));
    try {
      const out = join(dir, "household.json");
      assert.equal(run("--today", today, "--out", out).status, 0);
      assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), data);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("fails with one line on a bad argument", () => {
    const { status, stderr } = run("--months", "many");
    assert.equal(status, 1);
    assert.match(stderr, /^household: months must be/);
  });
});
