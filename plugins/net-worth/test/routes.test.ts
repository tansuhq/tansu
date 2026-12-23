import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import { caller, type Page, type Row, start, viewer } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start({ now: "2030-06-15T12:00:00Z" });
});
afterEach(() => harness.close());

const { get, send, rows } = caller(() => harness);
const addAccount = async (name: string, assetClass = "cash", more = {}) =>
  (await send("/accounts", "POST", { name, class: assetClass, ...more })).body.id as number;
const addBalance = async (accountId: number, month = "2030-01", balance = 150_000) =>
  (await send("/balances", "POST", { accountId, month, balance })).body.id as number;
const changed = (months?: string[]) => [{ contractId: "asset-balances@1", ...(months ? { months } : {}) }];

describe("the accounts", () => {
  it("are listed with their balances, and offered to a select", async () => {
    const conto = await addAccount("  Conto ");
    const home = await addAccount("Home", "property");
    const fund = await addAccount("Locked fund", "investments", { liquid: false });
    await addBalance(conto);
    await addBalance(conto, "2030-02");
    expect(await rows("/accounts")).toEqual([
      { id: conto, name: "Conto", class: "cash", liquid: true, elsewhereFrom: null, version: 1, balances: 2 },
      { id: home, name: "Home", class: "property", liquid: false, elsewhereFrom: null, version: 1, balances: 0 },
      {
        id: fund,
        name: "Locked fund",
        class: "investments",
        liquid: false,
        elsewhereFrom: null,
        version: 1,
        balances: 0,
      },
    ]);
    expect(await (await get("/accounts/options")).json()).toEqual([
      { value: conto, label: "Conto" },
      { value: home, label: "Home" },
      { value: fund, label: "Locked fund" },
    ]);
  });

  it("refuse a missing or taken name and an unknown class, each with a text", async () => {
    const id = await addAccount("Conto");
    for (const [body, field, message] of [
      [{ name: " ", class: "cash" }, "name", "accountName"],
      [{ name: "x".repeat(101), class: "cash" }, "name", "accountName"],
      [{ class: "cash" }, "name", "accountName"],
      [{ name: "CONTO", class: "cash" }, "name", "accountTaken"],
      [{ name: "Home", class: "castle" }, "class", "class"],
      [{ name: "Home", class: "property", liquid: "no" }, "liquid", "liquid"],
      [{ name: "Home", class: "property", elsewhereFrom: "2030" }, "elsewhereFrom", "elsewhere"],
    ] as const) {
      const { status, body: answer } = await send("/accounts", "POST", body);
      expect(status).toBe(422);
      expect(answer).toMatchObject({ error: { fields: { [field]: `net-worth:errors.${message}` } } });
      expect(en.errors[message]).toBeTruthy();
    }
    // Its own name in another case is not taken.
    const rename = { id, version: 1, name: "CONTO", class: "other", liquid: true };
    expect(await send("/accounts", "PATCH", rename)).toEqual({ status: 200, body: { id, version: 2 } });
    expect((await send("/accounts", "PATCH", { ...rename, version: 2, name: "" })).status).toBe(422);
    expect((await rows("/accounts"))[0]).toMatchObject({ name: "CONTO", class: "other", liquid: true });
  });

  it("never vanish with their balances in silence", async () => {
    const conto = await addAccount("Conto");
    const other = await addAccount("Other");
    await addBalance(conto);
    await addBalance(other);
    const remove = (more: object) => send("/accounts", "DELETE", { id: conto, version: 1, ...more });
    for (const more of [{}, { withBalances: false }, { withBalances: "yes" }])
      expect(await remove(more)).toMatchObject({
        status: 422,
        body: { error: { fields: { withBalances: "net-worth:errors.accountInUse" } } },
      });
    expect(en.errors.accountInUse).toBeTruthy();
    expect(await rows("/balances")).toHaveLength(2);
    expect((await remove({ withBalances: true })).status).toBe(200);
    expect(await rows("/accounts")).toMatchObject([{ id: other, balances: 1 }]);
    expect(await rows("/balances")).toMatchObject([{ accountId: other }]);
    // One without balances needs nothing.
    const empty = await addAccount("Empty");
    expect((await send("/accounts", "DELETE", { id: empty, version: 1 })).status).toBe(200);
  });

  it("refuse a write on a row that is gone or has changed", async () => {
    const id = await addAccount("Conto");
    const values = { name: "C", class: "cash" };
    for (const method of ["PATCH", "DELETE"]) {
      expect((await send("/accounts", method, { ...values, id: 99, version: 1 })).status).toBe(404);
      expect((await send("/accounts", method, { ...values, id, version: 9 })).status).toBe(409);
      expect((await send("/accounts", method, values)).status).toBe(400);
    }
  });
});

describe("the balances", () => {
  it("name every wrong field at once, each with a text", async () => {
    const wrong = { month: "2030-13", balance: -1, costBasis: 0.5, accountId: 9 };
    const { status, body } = await send("/balances", "POST", wrong);
    expect(status).toBe(422);
    const messages = { month: "month", balance: "balance", costBasis: "costBasis", accountId: "account" } as const;
    expect(body.error).toMatchObject({
      fields: Object.fromEntries(Object.entries(messages).map(([k, v]) => [k, `net-worth:errors.${v}`])),
    });
    for (const message of Object.values(messages)) expect(en.errors[message]).toBeTruthy();
  });

  it("are one for each account and month, up to the current month", async () => {
    const [conto, home] = [await addAccount("Conto"), await addAccount("Home", "property")];
    const id = await addBalance(conto, "2030-06", 0);
    await addBalance(home, "2030-06");
    const month = async (body: object, method = "POST") =>
      ((await send("/balances", method, { accountId: conto, balance: 1, ...body })).body.error as { fields: object })
        ?.fields;
    expect(await month({ month: "2030-06" })).toEqual({ month: "net-worth:errors.monthTaken" });
    expect(await month({ month: "2030-07" })).toEqual({ month: "net-worth:errors.monthAhead" });
    const may = await addBalance(conto, "2030-05");
    expect(await month({ id: may, version: 1, month: "2030-06" }, "PATCH")).toEqual({
      month: "net-worth:errors.monthTaken",
    });
    // A row does not collide with itself.
    expect(await month({ id, version: 1, month: "2030-06", costBasis: 3 }, "PATCH")).toBeUndefined();
    expect(en.errors.monthTaken && en.errors.monthAhead).toBeTruthy();
    expect((await rows("/balances", { accountId: conto, from: "2030-06" }))[0]).toEqual({
      ...{ id, version: 2, month: "2030-06", balance: 1, costBasis: 3, accountId: conto, account: "Conto" },
    });
  });

  it("visit every row once with any sort, even with ties", async () => {
    const ids = [await addAccount("b"), await addAccount("A"), await addAccount("c")] as const;
    for (let i = 0; i < 15; i++) await addBalance(ids[i % 3] as number, `2030-0${(i % 5) + 1}`, (i % 4) * 100);
    const all = (await rows("/balances")).map((row) => row.id).sort((a, b) => a - b);
    expect(all).toHaveLength(15);
    for (const sort of ["month", "balance", "account"])
      for (const direction of ["asc", "desc"]) {
        const visited: Row[] = [];
        let cursor: string | null = "";
        while (cursor !== null) {
          const next: Page = await (await get("/balances", { sort, direction, limit: 4, cursor })).json();
          visited.push(...next.rows);
          cursor = next.nextCursor;
        }
        expect(
          visited.map((row) => row.id).sort((a, b) => a - b),
          `${sort} ${direction}`,
        ).toEqual(all);
        const values = visited.map((row) =>
          sort === "balance" ? Number(row.balance) : String(row[sort]).toLowerCase(),
        );
        const ordered = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        expect(values, `${sort} ${direction}`).toEqual(direction === "asc" ? ordered : ordered.reverse());
      }
  });

  it("are filtered by months and account, and refuse a query they cannot read", async () => {
    const [conto, home] = [await addAccount("Conto"), await addAccount("Home", "property")];
    for (const month of ["2030-01", "2030-02", "2030-03"]) await addBalance(conto, month);
    await addBalance(home, "2030-02");
    const months = async (query: Record<string, string | number>) =>
      (await rows("/balances", query)).map((row) => row.month);
    expect(await months({ from: "2030-02", to: "2030-02" })).toEqual(["2030-02", "2030-02"]);
    expect(await months({ accountId: conto, from: "2030-02", to: "" })).toEqual(["2030-03", "2030-02"]);
    for (const query of [{ from: "2030-13" }, { accountId: "x" }, { sort: "id" }] as Record<string, string>[])
      expect((await get("/balances", query)).status, JSON.stringify(query)).toBe(400);
  });

  it("change and go only at the version the user saw, by an editor's hand", async () => {
    const accountId = await addAccount("Conto");
    const id = await addBalance(accountId);
    const values = { month: "2030-02", balance: 1, accountId };
    expect((await send("/balances", "PATCH", { ...values, id, version: 1 })).body).toEqual({ id, version: 2 });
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
    const accountId = await addAccount("Conto");
    harness.sql.all(
      `INSERT INTO net_worth_balances (month, balance, account_id, connector, external_id)
       VALUES ('2030-02', 900, ?, 'csv:bank', 'x-1')`,
      accountId,
    );
    const [row] = await rows("/balances");
    expect(row?.sourceUrl).toBe("csv:bank");
    const values = { month: "2030-02", balance: 1, accountId, id: row?.id, version: row?.version };
    for (const method of ["PATCH", "DELETE"]) expect((await send("/balances", method, values)).status).toBe(409);
    // The user's own balance for that month goes beside it.
    expect((await send("/balances", "POST", { month: "2030-02", balance: 1, accountId })).status).toBe(201);
  });
});

it("a write announces the months it touched, or none when it is an account's", async () => {
  const told = async (path: string, method: string, body: unknown) => {
    harness.emitted.length = 0;
    const { id } = (await send(path, method, body)).body;
    return { id: id as number, events: [...harness.emitted] };
  };
  const account = await told("/accounts", "POST", { name: "Conto", class: "cash" });
  expect(account.events).toEqual(changed());
  const values = { accountId: account.id, month: "2030-01", balance: 5 };
  const { id, events } = await told("/balances", "POST", values);
  expect(events).toEqual(changed(["2030-01"]));
  const moved = await told("/balances", "PATCH", { ...values, id, version: 1, month: "2029-12" });
  expect(moved.events).toEqual(changed(["2029-12", "2030-01"]));
  expect((await told("/balances", "DELETE", { id, version: 2 })).events).toEqual(changed(["2029-12"]));
  const rename = { id: account.id, version: 1, name: "C", class: "other" };
  expect((await told("/accounts", "PATCH", rename)).events).toEqual(changed());
  expect((await told("/balances", "POST", { ...values, balance: "x" })).events).toEqual([]);
  expect((await told("/accounts", "DELETE", { id: account.id, version: 2 })).events).toEqual(changed());
});
