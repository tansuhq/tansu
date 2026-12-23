import { createHarness } from "@tansuhq/sdk/testing";
import { describe, expect, it, vi } from "vitest";
import { SheetError, sheetUrl, spreadsheetId } from "../src/client.ts";
import plugin from "../src/index.ts";
import { restClient } from "../src/rest-client.ts";

const ID = "1InventedSpreadsheetIdentifier_-0";
const TOKEN = "an-invented-token";

/** Google, answering each request with the next of `answers`; the last one again after that. */
async function google(answers: (Response | Error)[]) {
  const asked: Request[] = [];
  const transport = async (input: Request | string | URL) => {
    asked.push(input as Request);
    const answer = answers[Math.min(asked.length, answers.length) - 1] as Response | Error;
    if (answer instanceof Error) throw answer;
    // Only the spent quota is answered more than once.
    return answer.status === 429 ? answer.clone() : answer;
  };
  const dir = new URL("..", import.meta.url).pathname;
  const harness = await createHarness({ dir, plugin, fetch: transport as typeof fetch });
  const waited: number[] = [];
  const client = restClient({
    id: ID,
    fetch: harness.api.http.fetch,
    token: async () => TOKEN,
    signal: harness.api.signal,
    wait: async (ms) => void waited.push(ms),
    random: () => 0,
  });
  return { client, asked, waited, harness };
}
const failure = (status: number, code = "", more: object = {}) =>
  Response.json({ error: { status: code, message: "quotes a secret cell", ...more } }, { status });
const problem = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: SheetError) => error.problem,
  );

describe("the sheet client", () => {
  it("lists the tabs that have cells", async () => {
    const { client, asked } = await google([
      Response.json({
        properties: { title: "Household" },
        sheets: [
          { properties: { sheetId: 0, title: "Spese" } },
          { properties: { sheetId: 7, title: "Chart", sheetType: "OBJECT" } },
          { properties: { sheetId: 9, title: "2030-01", sheetType: "GRID" } },
        ],
      }),
    ]);
    expect(await client.open()).toEqual({
      title: "Household",
      tabs: [
        { id: 0, title: "Spese" },
        { id: 9, title: "2030-01" },
      ],
    });
    expect(asked[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(asked[0]?.url).not.toContain(TOKEN);
  });

  it("reads several tabs in one request, whatever their names, and an empty one as no rows", async () => {
    const { client, asked } = await google([
      Response.json({
        valueRanges: [
          {
            values: [
              ["Data", "Importo"],
              [47_484, 12.5],
            ],
          },
          {},
        ],
      }),
    ]);
    expect(await client.read(["Anna's & co", "Vuota"])).toEqual([
      [
        ["Data", "Importo"],
        [47_484, 12.5],
      ],
      [],
    ]);
    expect(asked).toHaveLength(1);
    const { pathname, searchParams } = new URL(asked[0]?.url ?? "");
    expect(pathname).toBe(`/v4/spreadsheets/${ID}/values:batchGet`);
    expect(searchParams.getAll("ranges")).toEqual(["'Anna''s & co'", "'Vuota'"]);
    expect(searchParams.get("valueRenderOption")).toBe("UNFORMATTED_VALUE");
    expect(await client.read([])).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  it("reads more tabs than one address can name in several requests, in order", async () => {
    const answer = (from: number, count: number) =>
      Response.json({ valueRanges: Array.from({ length: count }, (_, i) => ({ values: [[from + i]] })) });
    const { client, asked } = await google([answer(0, 100), answer(100, 20)]);
    const read = await client.read(Array.from({ length: 120 }, (_, i) => `Tab ${i}`));
    expect(read.map(([row]) => row?.[0])).toEqual(Array.from({ length: 120 }, (_, i) => i));
    expect(new URL(asked[1]?.url ?? "").searchParams.getAll("ranges")[0]).toBe("'Tab 100'");
  });

  it("waits longer each time the quota is spent or Google is down, then goes on", async () => {
    const { client, waited } = await google([
      failure(429),
      failure(503),
      new TypeError("network"),
      Response.json({ valueRanges: [{ values: [[1]] }] }),
    ]);
    expect(await client.read(["A"])).toEqual([[[1]]]);
    expect(waited).toEqual([1_000, 2_000, 4_000]);
  });

  it("gives up after five waits", async () => {
    const { client, asked, waited } = await google([failure(429)]);
    expect(await problem(client.open())).toBe("quota");
    expect(asked).toHaveLength(6);
    expect(waited).toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);
  });

  it.each([
    ["a sheet nobody shared", failure(403, "PERMISSION_DENIED"), "not_shared"],
    ["an API nobody switched on", failure(403, "", { details: [{}, { reason: "SERVICE_DISABLED" }] }), "api_disabled"],
    ["a token refused", failure(401), "credentials"],
    ["no such sheet", failure(404), "not_found"],
    ["an Excel file", failure(400, "FAILED_PRECONDITION"), "not_a_sheet"],
    ["a tab that is gone", failure(400, "INVALID_ARGUMENT"), "no_tab"],
    ["a refusal it does not know", new Response("<html>", { status: 418 }), "bad_answer"],
    ["an answer that is no JSON", new Response("<html>"), "bad_answer"],
    ["an answer of another shape", Response.json({ valueRanges: [] }), "bad_answer"],
    ["too much", new Response("[]", { headers: { "content-length": "99999999" } }), "too_large"],
  ])("does not try again on %s, and says which it was", async (_what, answer, expected) => {
    const { client, asked } = await google([answer]);
    expect(await problem(client.read(["A"]))).toBe(expected);
    expect(asked).toHaveLength(1);
  });

  it("puts no cell, address or token in an error or a log line", async () => {
    const { client, harness } = await google([failure(403)]);
    const error = await client.open().catch((caught: Error) => caught);
    expect(error).toBeInstanceOf(SheetError);
    const said = `${(error as Error).stack}${JSON.stringify(error)}${JSON.stringify(harness.logs)}`;
    for (const secret of [ID, TOKEN, "secret cell"]) expect(said).not.toContain(secret);
    const odd = await google([Response.json({})]);
    expect(await problem(odd.client.open())).toBe("bad_answer");
  });

  it("stops waiting when the plugin stops", async () => {
    vi.useFakeTimers();
    const stop = new AbortController();
    const fetch = async () => failure(429);
    const client = restClient({ id: ID, fetch, token: async () => TOKEN, signal: stop.signal });
    const asked = problem(client.open());
    await vi.advanceTimersByTimeAsync(2_500);
    stop.abort();
    expect(await asked).toBe("unavailable");
    vi.useRealTimers();
    expect(await problem(client.open())).toBe("quota");
  });
});

describe("a spreadsheet's address", () => {
  it("is found in the link the browser shows, or given by itself", () => {
    for (const text of [
      ID,
      ` https://docs.google.com/spreadsheets/d/${ID}/edit?gid=0#gid=0 `,
      `https://docs.google.com/spreadsheets/u/1/d/${ID}`,
    ])
      expect(spreadsheetId(text)).toBe(ID);
    for (const text of [
      "",
      "short",
      `https://example.org/spreadsheets/d/${ID}/edit`,
      `http://docs.google.com/spreadsheets/d/${ID}`,
    ])
      expect(spreadsheetId(text)).toBeNull();
    expect(sheetUrl(ID, 9)).toBe(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=9`);
    expect(sheetUrl(ID)).toBe(`https://docs.google.com/spreadsheets/d/${ID}/edit`);
  });
});
