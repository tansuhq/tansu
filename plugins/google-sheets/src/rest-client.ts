import { type HttpFetch, HttpLimitError } from "@tansuhq/sdk";
import type { Cell } from "@tansuhq/sdk/tabular";
import { type OwnTab, type SheetClient, SheetError, type SheetProblem, type SheetWriter } from "./client.ts";

// The sheet client over the Sheets REST API, version 4. The token comes from
// outside, so nothing here knows how the plugin signed in.

const API = "https://sheets.googleapis.com/v4/spreadsheets";
const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
/** Tabs in one request: their names are in its address, which cannot be endless. */
const MAX_RANGES = 100;
/** Rows written in one request, which Google applies whole or not at all: about 2 MB, the size it recommends. */
const MAX_ROWS = 5000;
/** Google's quotas are per minute, and it asks for waits that double. */
const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];

export type RestOptions = {
  id: string;
  fetch: HttpFetch;
  /** An access token that is valid now. */
  token(): Promise<string>;
  /** The account the token is for: the one that may still edit a tab once it is protected. */
  account?: string | undefined;
  /** Stops a wait when the plugin stops. */
  signal: AbortSignal;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
};

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new SheetError("unavailable"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });

type ErrorBody = { error?: { status?: string; details?: { reason?: string }[] } };

type Purpose = "open" | "read" | "write";

/** What a refusal means. Google's own message is dropped: it can quote the request. */
async function problemOf(response: Response, purpose: Purpose): Promise<SheetProblem> {
  if (response.status === 401) return "credentials";
  if (response.status === 404) return "not_found";
  if (response.status === 429) return "quota";
  if (response.status >= 500) return "unavailable";
  const { error } = ((await response.json().catch(() => null)) ?? {}) as ErrorBody;
  if (response.status === 403) {
    if (error?.details?.some(({ reason }) => reason === "SERVICE_DISABLED")) return "api_disabled";
    return purpose === "write" ? "not_editor" : "not_shared";
  }
  if (error?.status === "FAILED_PRECONDITION") return "not_a_sheet";
  // Among the plugin's requests, only a range that names a missing tab is an invalid argument.
  return purpose === "read" && error?.status === "INVALID_ARGUMENT" ? "no_tab" : "bad_answer";
}

const quoted = (title: string) => `'${title.replaceAll("'", "''")}'`;

/** The day a sheet counts from. */
const EPOCH = Date.UTC(1899, 11, 30);
const DAY_MS = 24 * 60 * 60 * 1000;
const FORMATS = {
  date: { type: "DATE", pattern: "yyyy-mm-dd" },
  month: { type: "DATE", pattern: "yyyy-mm" },
  money: { type: "NUMBER", pattern: "#,##0.00" },
  text: null,
};
const textCell = (text: string) => ({ userEnteredValue: { stringValue: text } });
/** A cell as a typed value: Google reads no text as a formula, whatever it starts with. */
function cellOf(value: string | number | null, kind: OwnTab["columns"][number]["kind"]) {
  if (value === null) return {};
  const numberFormat = FORMATS[kind];
  if (!numberFormat) return textCell(String(value));
  const numberValue = typeof value === "number" ? value : (Date.parse(value) - EPOCH) / DAY_MS;
  return { userEnteredValue: { numberValue }, userEnteredFormat: { numberFormat } };
}

export function restClient(options: RestOptions): SheetClient & SheetWriter {
  const { id, fetch, token, account, signal, wait = sleep, random = Math.random } = options;

  async function ask(path: string, query: [string, string][], purpose: Purpose, body?: object): Promise<unknown> {
    const url = `${API}/${encodeURIComponent(id)}${path}?${new URLSearchParams(query)}`;
    for (let attempt = 0; ; attempt++) {
      const authorization = `Bearer ${await token()}`;
      let problem: SheetProblem;
      try {
        const response = await fetch(url, {
          ...(body && { method: "POST", body: JSON.stringify(body) }),
          headers: {
            accept: "application/json",
            authorization,
            ...(body && { "content-type": "application/json" }),
          },
          redirect: "error",
          timeoutMs: TIMEOUT_MS,
          maxBytes: MAX_BYTES,
        });
        if (response.ok) return await response.json();
        problem = await problemOf(response, purpose);
      } catch (error) {
        if (error instanceof HttpLimitError) throw new SheetError("too_large");
        if (error instanceof SyntaxError) throw new SheetError("bad_answer");
        problem = "unavailable";
      }
      const pause = WAITS_MS[attempt];
      if (pause === undefined || signal.aborted || (problem !== "quota" && problem !== "unavailable"))
        throw new SheetError(problem);
      // Instances that failed together must not come back together.
      await wait(pause + Math.floor(random() * 1_000), signal);
    }
  }

  async function batch(titles: readonly string[]): Promise<Cell[][][]> {
    const answer = (await ask(
      "/values:batchGet",
      [
        ...titles.map((title): [string, string] => ["ranges", quoted(title)]),
        ["majorDimension", "ROWS"],
        ["valueRenderOption", "UNFORMATTED_VALUE"],
        ["dateTimeRenderOption", "SERIAL_NUMBER"],
        ["fields", "valueRanges.values"],
      ],
      "read",
    )) as { valueRanges?: { values?: Cell[][] }[] } | null;
    const ranges = answer?.valueRanges;
    if (!Array.isArray(ranges) || ranges.length !== titles.length) throw new SheetError("bad_answer");
    // An empty tab has no `values` at all.
    return ranges.map(({ values }) => values ?? []);
  }

  return {
    async open() {
      const fields = "properties.title,sheets.properties(sheetId,title,sheetType)";
      const answer = (await ask("", [["fields", fields]], "open")) as {
        properties?: { title?: string };
        sheets?: { properties?: { sheetId?: number; title?: string; sheetType?: string } }[];
      } | null;
      if (typeof answer?.properties?.title !== "string") throw new SheetError("bad_answer");
      const tabs = (answer.sheets ?? []).flatMap(({ properties: { sheetId, title, sheetType = "GRID" } = {} }) =>
        // A chart on a tab of its own has no cells.
        typeof sheetId === "number" && typeof title === "string" && sheetType === "GRID"
          ? [{ id: sheetId, title }]
          : [],
      );
      return { title: answer.properties.title, tabs };
    },

    async read(titles) {
      const cells: Cell[][][] = [];
      for (let at = 0; at < titles.length; at += MAX_RANGES)
        cells.push(...(await batch(titles.slice(at, at + MAX_RANGES))));
      return cells;
    },

    async hasFormula(titles) {
      if (titles.length === 0) return false;
      const answer = (await ask(
        "",
        [
          ...titles.map((title): [string, string] => ["ranges", quoted(title)]),
          ["fields", "sheets.data.rowData.values.userEnteredValue.formulaValue"],
        ],
        "read",
      )) as {
        sheets?: { data?: { rowData?: { values?: { userEnteredValue?: { formulaValue?: string } }[] }[] }[] }[];
      } | null;
      return (answer?.sheets ?? []).some(({ data = [] }) =>
        data.some(({ rowData = [] }) =>
          rowData.some(({ values = [] }) => values.some((cell) => cell.userEnteredValue?.formulaValue !== undefined)),
        ),
      );
    },

    async write(tabs) {
      const send = (requests: object[]) => ask(":batchUpdate", [["fields", "spreadsheetId"]], "write", { requests });
      let requests: object[] = [];
      for (const { id: sheetId, title, isNew, columns, rows } of tabs) {
        // Google freezes no row of a tab that has no other, so an empty copy keeps a blank one.
        const gridProperties = {
          rowCount: Math.max(2, rows.length + 1),
          columnCount: columns.length,
          frozenRowCount: 1,
        };
        requests.push(
          ...(isNew
            ? [
                { addSheet: { properties: { sheetId, title, gridProperties } } },
                {
                  addProtectedRange: {
                    protectedRange: {
                      range: { sheetId },
                      description: "Tansu",
                      warningOnly: false,
                      editors: { users: account ? [account] : [] },
                    },
                  },
                },
              ]
            : [
                {
                  updateSheetProperties: {
                    properties: { sheetId, gridProperties },
                    fields: "gridProperties(rowCount,columnCount,frozenRowCount)",
                  },
                },
              ]),
        );
        const cells = [
          { values: columns.map(({ title }) => textCell(title)) },
          ...rows.map((row) => ({
            values: columns.map(({ kind }, i) => cellOf(row[i] ?? null, kind)),
          })),
        ];
        for (let at = 0; at < cells.length; at += MAX_ROWS) {
          const isLast = at + MAX_ROWS >= cells.length;
          requests.push({
            updateCells: {
              // The last piece has no end, and what its rows do not cover is cleared.
              range: { sheetId, startRowIndex: at, ...(!isLast && { endRowIndex: at + MAX_ROWS }) },
              rows: cells.slice(at, at + MAX_ROWS),
              fields: "userEnteredValue,userEnteredFormat.numberFormat",
            },
          });
          if (isLast) continue;
          await send(requests);
          requests = [];
        }
      }
      await send(requests);
    },
  };
}
