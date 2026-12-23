import { createHarness } from "@tansuhq/sdk/testing";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { scriptUrl } from "../src/bridge-client.ts";
import { BRIDGE_VERSION, bridgeScript, sha256 } from "../src/bridge-script.ts";
import type { BridgeInfo } from "../src/bridges.ts";
import plugin from "../src/index.ts";
import { bridges } from "../src/schema.ts";
import { appsScript, EXEC } from "./apps-script.ts";
import { ID, keeper, mapping, URL_OF } from "./fake.ts";

const TABS = {
  Spese: [
    ["Data", "Importo", "Categoria"],
    [new Date("2030-01-31T23:30:00Z"), 12.5, "Food"],
  ],
};
async function app(id?: string) {
  const { state, transport } = appsScript(TABS, id);
  const { rows, provider } = keeper();
  const harness = await createHarness({
    dir: new URL("..", import.meta.url).pathname,
    plugin,
    providers: { "expenses.ingest@1": provider },
    fetch: transport as unknown as typeof fetch,
  });
  const send = async (path: string, method: string, body: unknown) => {
    const response = await harness.request(path, {
      method,
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
    return (await response.json()) as Record<string, unknown> & { error?: { fields: Record<string, string> } };
  };
  const list = async () => ((await (await harness.request("/bridges")).json()) as { rows: BridgeInfo[] }).rows;
  const make = () => send("/bridges", "POST", { url: URL_OF });
  const publish = async (url = EXEC) => (await send("/bridges", "PATCH", { id: 1, url })).error?.fields.url;
  /** The user makes a script, pastes it as it is, and gives its address back. */
  const connect = async () => {
    await make();
    state.script = (await list())[0]?.script ?? null;
    expect(await publish()).toBeUndefined();
  };
  const secrets = () =>
    harness.sql.all("SELECT secret, next_secret FROM google_sheets_bridges") as {
      secret: string | null;
      next_secret: string | null;
    }[];
  const open = async () => (await send("/open", "POST", { url: URL_OF })).error?.fields.sheet;
  return { state, harness, send, list, make, publish, connect, secrets, open, rows };
}
const said = (code: string) => `google-sheets:${code}`;

describe("a script in the sheet", () => {
  it("lets Tansu read the sheet's tabs, a day as the sheet's own clock has it", async () => {
    const { connect, send, list, rows, state } = await app();
    await connect();
    expect(await list()).toEqual([
      { id: 1, spreadsheetId: ID, spreadsheetTitle: "Household", url: EXEC, script: null },
    ]);
    expect(await send("/open", "POST", { url: URL_OF })).toEqual({
      spreadsheetId: ID,
      title: "Household",
      tabs: [{ id: 0, title: "Spese" }],
    });
    await send("/links", "POST", { name: "Home", spreadsheetId: ID, tabId: 0, mapping });
    // Half past midnight on 1 February in Rome.
    expect(rows()).toEqual(["2030-02 Food 1250"]);
    expect(await send("/table", "POST", { spreadsheetId: ID, tab: "Gone" })).toMatchObject({
      error: { fields: { sheet: said("problems.no_tab") } },
    });
    expect(new Set(state.asked.map(({ url, method }) => `${method} ${new URL(url).host}`))).toEqual(
      new Set(["POST script.google.com", "GET script.googleusercontent.com"]),
    );
  });

  it("answers nothing to another secret, and neither holds nor shows its own", async () => {
    const { connect, state, open, secrets, harness, list } = await app();
    await connect();
    const secret = String(secrets()[0]?.secret);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(state.script).not.toContain(secret);
    expect(state.script).toContain(await sha256(secret));
    expect(JSON.stringify([await list(), harness.logs, await harness.runExport()])).not.toContain(secret);
    // Google's second address gets no secret.
    expect(state.asked.filter(({ body }) => body.includes(secret)).map(({ url }) => url)).toEqual([EXEC]);
    state.script = bridgeScript(await sha256("another"));
    expect(await open()).toBe(said("problems.script_secret"));
  });

  it("is replaced without a gap: the old one works until the new one is published", async () => {
    const { connect, make, state, open, list, publish, secrets } = await app();
    await connect();
    const old = secrets()[0]?.secret;
    await make();
    expect(await open()).toBeUndefined();
    expect(await publish()).toBe(said("problems.script_secret"));
    state.script = (await list())[0]?.script ?? null;
    expect(await open()).toBe(said("problems.script_secret"));
    expect(await publish()).toBeUndefined();
    expect(await open()).toBeUndefined();
    expect(secrets()).toEqual([{ secret: expect.not.stringMatching(old as string), next_secret: null }]);
  });

  it.each([
    ["another version", "script_version", () => Response.json({ tansu: BRIDGE_VERSION + 1 })],
    ["a redirect to Google's sign-in", "script_access", () => Response.redirect("https://accounts.google.com/x")],
    [
      "a redirect to another host",
      "script_access",
      () => Response.redirect("https://script.googleusercontent.com.example.org/"),
    ],
    ["a redirect to nowhere", "script_access", () => new Response(null, { status: 302 })],
    ["a refusal", "script_access", () => new Response("", { status: 403 })],
    ["a script taken down", "script_gone", () => new Response("", { status: 404 })],
    ["too many requests", "quota", () => new Response("", { status: 429 })],
    ["a failure of Google's", "unavailable", () => new Response("", { status: 500 })],
    ["an error page", "bad_answer", () => new Response("<html>")],
    ["another program's answer", "bad_answer", () => Response.json({ hello: 1 })],
    ["no tabs", "bad_answer", () => Response.json({ tansu: BRIDGE_VERSION, id: ID, title: "T", tabs: [{}] })],
    ["too long an answer", "too_large", () => new Response("", { headers: { "content-length": "99999999" } })],
  ])("says what is wrong on %s", async (_what, code, instead) => {
    const { connect, state, open } = await app();
    await connect();
    const before = state.asked.length;
    state.instead = instead;
    expect(await open()).toBe(said(`problems.${code}`));
    expect(state.asked).toHaveLength(before + 1);
  });

  it("does not take tables that are not", async () => {
    const { connect, state, send } = await app();
    await connect();
    for (const tables of [null, [], [7]]) {
      state.instead = () => Response.json({ tansu: BRIDGE_VERSION, tables });
      expect((await send("/table", "POST", { spreadsheetId: ID, tab: "Spese" })).error?.fields.sheet).toBe(
        said("problems.bad_answer"),
      );
    }
  });

  it("is taken only from Google's address, and only for its own sheet", async () => {
    const { make, publish, state, list, send } = await app("2AnotherSpreadsheetIdentifier_-0");
    await make();
    for (const url of [
      "",
      EXEC.replace("https", "http"),
      `${EXEC}?x=1`,
      EXEC.replace("google.com", "google.com.example.org"),
    ])
      expect(await publish(url)).toBe(said("errors.scriptUrl"));
    expect(scriptUrl(` ${EXEC} `)).toBe(EXEC);
    expect(state.asked).toHaveLength(0);
    state.script = (await list())[0]?.script ?? null;
    expect(await publish()).toBe(said("errors.otherSheet"));
    expect(await list()).toMatchObject([{ url: null }]);
    expect((await send("/bridges", "POST", { url: "x" })).error?.fields.url).toBe(said("errors.url"));
  });

  it("is forgotten, and the sheet needs the other way in again", async () => {
    const { connect, send, list, open, harness } = await app();
    await connect();
    expect(await send("/bridges", "DELETE", { id: 1 })).toEqual({ id: 1 });
    expect(await list()).toEqual([]);
    expect(await open()).toBe(said("problems.credentials"));
    for (const method of ["DELETE", "PATCH"])
      expect((await harness.request("/bridges", { method, body: JSON.stringify({ id: 1, url: EXEC }) })).status).toBe(
        404,
      );
  });

  it("only reads, and only its own spreadsheet", () => {
    const script = bridgeScript("0");
    expect(script).toContain("@OnlyCurrentDoc");
    // Every call it makes to Google, by name: none of them changes a sheet, sends or fetches.
    const calls = new Set([...script.matchAll(/\.(\w+)\(/g)].map(([, name]) => name));
    expect([...calls].sort()).toEqual(
      [
        "call",
        "computeDigest",
        "createTextOutput",
        "filter",
        "formatDate",
        "getActiveSpreadsheet",
        "getDataRange",
        "getId",
        "getName",
        "getSheetByName",
        "getSheetId",
        "getSheets",
        "getSpreadsheetTimeZone",
        "getType",
        "getValues",
        "isArray",
        "join",
        "map",
        "padStart",
        "parse",
        "setMimeType",
        "stringify",
        "toString",
      ].sort(),
    );
  });

  it("mirrors its table in Drizzle", async () => {
    const { harness } = await app();
    const { name, columns } = getTableConfig(bridges);
    const sql = harness.sql.all(`PRAGMA table_info(${name})`) as Record<string, string | number | null>[];
    expect(sql.map((c) => [c.name, c.type, c.notnull === 1 || c.pk === 1])).toEqual(
      columns.map((c) => [c.name, c.getSQLType().toUpperCase(), c.notNull || c.primary]),
    );
  });
});
