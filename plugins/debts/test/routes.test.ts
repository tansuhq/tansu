import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import { caller, seed, start, viewer } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start();
});
afterEach(() => harness.close());

const { get, send, rows } = caller(() => harness);
const terms = { principal: 1_200_000, rate: 0.0325, instalments: 120, firstMonth: "2030-04" };
const noTerms = { principal: null, rate: null, instalments: null, firstMonth: null };
const loan = { name: "Van", kind: "loan", ...terms };
const add = async (body: object = loan) => (await send("/liabilities", "POST", body)).body.id as number;

describe("the liabilities", () => {
  it("are listed with their terms, or without any", async () => {
    const van = await add({ ...loan, name: "  Van " });
    const card = await add({ name: "Card", kind: "credit" });
    const other = await add({ name: "Aunt", kind: "other", ...noTerms });
    expect(await rows("/liabilities")).toMatchObject([
      { id: van, version: 1, ...loan },
      { id: card, version: 1, name: "Card", kind: "credit", ...noTerms },
      { id: other, version: 1, name: "Aunt", kind: "other", ...noTerms },
    ]);
    expect(await (await get("/liabilities/options")).json()).toEqual([
      { value: van, label: "Van" },
      { value: card, label: "Card" },
      { value: other, label: "Aunt" },
    ]);
  });

  it("refuse a missing or taken name and an unknown kind, each with a text", async () => {
    const id = await add();
    for (const [body, field, message] of [
      [{ ...loan, name: " " }, "name", "name"],
      [{ ...loan, name: "x".repeat(101) }, "name", "name"],
      [{ kind: "loan" }, "name", "name"],
      [{ ...loan, name: "VAN" }, "name", "taken"],
      [{ ...loan, name: "Car", kind: "overdraft" }, "kind", "kind"],
    ] as const) {
      const { status, body: answer } = await send("/liabilities", "POST", body);
      expect(status).toBe(422);
      expect(answer).toMatchObject({ error: { fields: { [field]: `debts:errors.${message}` } } });
      expect(en.errors[message]).toBeTruthy();
    }
    // Its own name in another case is not taken.
    const rename = { id, version: 1, name: "VAN", kind: "mortgage" };
    expect(await send("/liabilities", "PATCH", rename)).toEqual({ status: 200, body: { id, version: 2 } });
    expect(await rows("/liabilities")).toMatchObject([{ ...rename, ...noTerms, version: 2 }]);
    expect((await send("/liabilities", "PATCH", { ...rename, version: 2, name: "" })).status).toBe(422);
  });

  it("refuse terms that cannot be, naming every wrong field", async () => {
    const fields = async (more: object) =>
      ((await send("/liabilities", "POST", { ...loan, ...more })).body.error as { fields: object })?.fields;
    for (const [field, values] of Object.entries({
      principal: [0, -5, 10.5, "9", 2 ** 53],
      rate: [-0.01, 1.01, "3"],
      instalments: [0, 601, 1.5],
      firstMonth: ["2030-13", "0999-12", "3000-01", 203_004],
    })) {
      for (const value of values)
        expect(await fields({ [field]: value }), `${field} ${value}`).toEqual({ [field]: `debts:errors.${field}` });
      expect(await fields({ [field]: null }), field).toEqual({ [field]: "debts:errors.terms" });
      expect(en.errors[field as keyof typeof terms]).toBeTruthy();
    }
    expect(en.errors.terms).toBeTruthy();
    expect(await fields({ principal: 0, rate: null })).toEqual({
      principal: "debts:errors.principal",
      rate: "debts:errors.terms",
    });
    expect(await rows("/liabilities")).toEqual([]);
    expect(await fields({ rate: 0, instalments: 1 })).toBeUndefined();
  });

  it("change and go only at the version the user saw, by an editor's hand", async () => {
    const id = await add();
    for (const method of ["PATCH", "DELETE"]) {
      expect((await send("/liabilities", method, { ...loan, id: 99, version: 1 })).status).toBe(404);
      expect((await send("/liabilities", method, { ...loan, id, version: 9 })).status).toBe(409);
      expect((await send("/liabilities", method, loan)).status).toBe(400);
      expect((await send("/liabilities", method, { ...loan, id, version: 1 }, viewer)).status).toBe(403);
    }
    expect((await send("/liabilities", "DELETE", { id, version: 1 })).status).toBe(200);
    expect(await rows("/liabilities")).toEqual([]);
  });
});

describe("the balances on record", () => {
  const june = { month: "2030-06", balance: 900 };
  const statement = async (body: object) => (await send("/balances", "POST", body)).body.id as number;
  beforeEach(async () => {
    await add();
    await add({ name: "Card", kind: "credit" });
  });

  it("name every wrong field at once, each with a text", async () => {
    const fields = async (body: object) =>
      ((await send("/balances", "POST", body)).body.error as { fields: object })?.fields;
    const texts = (messages: Record<string, string>) => {
      for (const message of Object.values(messages)) expect(en.errors[message as keyof typeof en.errors]).toBeTruthy();
      return Object.fromEntries(Object.entries(messages).map(([field, message]) => [field, `debts:errors.${message}`]));
    };
    expect(await fields({ month: "2030-13", balance: -1, payment: 0.5, interest: "x", liabilityId: 9 })).toEqual(
      texts({ month: "month", balance: "balance", payment: "payment", interest: "payment", liabilityId: "liability" }),
    );
    expect(await fields({ ...june, liabilityId: 1, month: "2030-07" })).toEqual(texts({ month: "monthAhead" }));
    expect(await fields({ ...june, liabilityId: 1, payment: 5, interest: 6 })).toEqual(
      texts({ interest: "interestOver" }),
    );
    expect(await fields({ ...june, liabilityId: 1, payment: 5, interest: 5 })).toBeUndefined();
    expect(await fields({ ...june, liabilityId: 1 })).toEqual(texts({ month: "monthTaken" }));
    expect(await fields({ ...june, liabilityId: 2, interest: 5 })).toBeUndefined();
  });

  it("are listed latest first, filtered by months and debt, and refuse a query they cannot read", async () => {
    for (const month of ["2030-04", "2030-06", "2030-05"]) await statement({ ...june, liabilityId: 1, month });
    const id = await statement({ ...june, liabilityId: 2, month: "2030-05", payment: 40, interest: 3 });
    const months = async (query: Record<string, string | number>) =>
      (await rows("/balances", query)).map((row) => `${row.liability} ${row.month}`);
    expect(await months({})).toEqual(["Van 2030-06", "Van 2030-05", "Card 2030-05", "Van 2030-04"]);
    expect(await months({ from: "2030-05", to: "2030-05", liabilityId: "" })).toEqual(["Van 2030-05", "Card 2030-05"]);
    expect(await rows("/balances", { liabilityId: 2 })).toEqual([
      {
        ...{ id, version: 1, month: "2030-05", balance: 900, payment: 40, interest: 3 },
        ...{ liabilityId: 2, liability: "Card" },
      },
    ]);
    for (const query of [{ from: "2030-13" }, { to: "x" }, { liabilityId: "x" }] as Record<string, string>[])
      expect((await get("/balances", query)).status, JSON.stringify(query)).toBe(400);
  });

  it("change and go only at the version the user saw, by an editor's hand", async () => {
    const values = { ...june, liabilityId: 2 };
    const id = await statement(values);
    expect((await send("/balances", "PATCH", { ...values, id, version: 1, balance: 1 })).body).toEqual({
      ...{ id, version: 2 },
    });
    expect((await send("/balances", "PATCH", { ...values, id, version: 2, balance: "1" })).status).toBe(422);
    for (const method of ["PATCH", "DELETE"]) {
      expect((await send("/balances", method, { ...values, id, version: 1 })).status).toBe(409);
      expect((await send("/balances", method, { ...values, id: 99, version: 1 })).status).toBe(404);
      expect((await send("/balances", method, { ...values, id, version: 2 }, viewer)).status).toBe(403);
    }
    expect((await send("/balances", "DELETE", { id, version: 2 })).status).toBe(200);
    expect(await rows("/balances")).toEqual([]);
  });

  it("are read-only when a connector wrote them", async () => {
    harness.sql.all(
      `INSERT INTO debts_balances (month, balance, liability_id, connector, external_id)
       VALUES ('2030-06', 900, 2, 'csv:bank', 'x-1')`,
    );
    const [row] = await rows("/balances");
    expect(row?.sourceUrl).toBe("csv:bank");
    const values = { ...june, liabilityId: 2, id: row?.id, version: row?.version };
    for (const method of ["PATCH", "DELETE"]) expect((await send("/balances", method, values)).status).toBe(409);
    // The user's own for that month goes beside it.
    expect((await send("/balances", "POST", { ...june, liabilityId: 2 })).status).toBe(201);
  });

  it("announce the months a write touched", async () => {
    const told = async (method: string, body: object) => {
      harness.emitted.length = 0;
      await send("/balances", method, body);
      return harness.emitted.map(({ months }) => months);
    };
    const values = { ...june, liabilityId: 1 };
    expect(await told("POST", values)).toEqual([["2030-06"]]);
    expect(await told("POST", values)).toEqual([]);
    expect(await told("PATCH", { ...values, id: 1, version: 1, month: "2030-04" })).toEqual([["2030-04", "2030-06"]]);
    expect(await told("DELETE", { id: 1, version: 2 })).toEqual([["2030-04"]]);
  });
});

it("a debt never vanishes with its balances in silence", async () => {
  const id = await add();
  await add({ name: "Card", kind: "credit" });
  const months = [{ month: "2030-04", balance: 5 }];
  seed(
    harness,
    ["Van", "Card"].map((name) => ({ name, kind: "loan", schedule: months })),
  );
  const left = () => harness.sql.all("SELECT liability_id FROM debts_balances");
  for (const more of [{}, { withBalances: false }, { withBalances: "yes" }])
    expect(await send("/liabilities", "DELETE", { id, version: 1, ...more })).toMatchObject({
      status: 422,
      body: { error: { fields: { withBalances: "debts:errors.inUse" } } },
    });
  expect(en.errors.inUse).toBeTruthy();
  expect(left()).toHaveLength(2);
  expect((await send("/liabilities", "DELETE", { id, version: 1, withBalances: true })).status).toBe(200);
  expect(left()).toEqual([{ liability_id: id + 1 }]);
});

it("a write is announced, and a refused one is not", async () => {
  const told = async (method: string, body: object) => {
    harness.emitted.length = 0;
    await send("/liabilities", method, body);
    return [...harness.emitted];
  };
  const changed = [{ contractId: "liabilities@1" }];
  expect(await told("POST", loan)).toEqual(changed);
  expect(await told("POST", loan)).toEqual([]);
  expect(await told("PATCH", { ...loan, id: 1, version: 1, rate: 0 })).toEqual(changed);
  expect(await told("DELETE", { id: 1, version: 1 })).toEqual([]);
  expect(await told("DELETE", { id: 1, version: 2 })).toEqual(changed);
});
