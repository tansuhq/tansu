import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import { caller, start, viewer } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start();
});
afterEach(() => harness.close());

const { send, rows } = caller(() => harness);
const terms = { principal: 1_200_000, rate: 0.0325, instalments: 120, firstMonth: "2030-04" };
const noTerms = { principal: null, rate: null, instalments: null, firstMonth: null };
const loan = { name: "Van", kind: "loan", ...terms };
const add = async (body: object = loan) => (await send("/liabilities", "POST", body)).body.id as number;

describe("the liabilities", () => {
  it("are listed with their terms, or without any", async () => {
    const van = await add({ ...loan, name: "  Van " });
    const card = await add({ name: "Card", kind: "credit" });
    const other = await add({ name: "Aunt", kind: "other", ...noTerms });
    expect(await rows("/liabilities")).toEqual([
      { id: van, version: 1, ...loan },
      { id: card, version: 1, name: "Card", kind: "credit", ...noTerms },
      { id: other, version: 1, name: "Aunt", kind: "other", ...noTerms },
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
    expect(await rows("/liabilities")).toEqual([{ ...rename, ...noTerms, version: 2 }]);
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
