import { type HttpFetch, HttpLimitError } from "@tansuhq/sdk";
import type { Cell } from "@tansuhq/sdk/tabular";
import { type SheetClient, SheetError, type SheetProblem } from "./client.ts";

// The sheet client over the Sheets REST API, version 4. The token comes from
// outside, so nothing here knows how the plugin signed in.

const API = "https://sheets.googleapis.com/v4/spreadsheets";
const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
/** Tabs in one request: their names are in its address, which cannot be endless. */
const MAX_RANGES = 100;
/** Google's quotas are per minute, and it asks for waits that double. */
const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];

export type RestOptions = {
  id: string;
  fetch: HttpFetch;
  /** An access token that is valid now. */
  token(): Promise<string>;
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

/** What a refusal means. Google's own message is dropped: it can quote the request. */
async function problemOf(response: Response, reading: boolean): Promise<SheetProblem> {
  if (response.status === 401) return "credentials";
  if (response.status === 404) return "not_found";
  if (response.status === 429) return "quota";
  if (response.status >= 500) return "unavailable";
  const { error } = ((await response.json().catch(() => null)) ?? {}) as ErrorBody;
  if (response.status === 403)
    return error?.details?.some(({ reason }) => reason === "SERVICE_DISABLED") ? "api_disabled" : "not_shared";
  if (error?.status === "FAILED_PRECONDITION") return "not_a_sheet";
  // Among the plugin's requests, only a range that names a missing tab is an invalid argument.
  return reading && error?.status === "INVALID_ARGUMENT" ? "no_tab" : "bad_answer";
}

const quoted = (title: string) => `'${title.replaceAll("'", "''")}'`;

export function restClient({ id, fetch, token, signal, wait = sleep, random = Math.random }: RestOptions): SheetClient {
  async function get(path: string, query: [string, string][], reading: boolean): Promise<unknown> {
    const url = `${API}/${encodeURIComponent(id)}${path}?${new URLSearchParams(query)}`;
    for (let attempt = 0; ; attempt++) {
      const authorization = `Bearer ${await token()}`;
      let problem: SheetProblem;
      try {
        const response = await fetch(url, {
          headers: { accept: "application/json", authorization },
          redirect: "error",
          timeoutMs: TIMEOUT_MS,
          maxBytes: MAX_BYTES,
        });
        if (response.ok) return await response.json();
        problem = await problemOf(response, reading);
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
    const answer = (await get(
      "/values:batchGet",
      [
        ...titles.map((title): [string, string] => ["ranges", quoted(title)]),
        ["majorDimension", "ROWS"],
        ["valueRenderOption", "UNFORMATTED_VALUE"],
        ["dateTimeRenderOption", "SERIAL_NUMBER"],
        ["fields", "valueRanges.values"],
      ],
      true,
    )) as { valueRanges?: { values?: Cell[][] }[] } | null;
    const ranges = answer?.valueRanges;
    if (!Array.isArray(ranges) || ranges.length !== titles.length) throw new SheetError("bad_answer");
    // An empty tab has no `values` at all.
    return ranges.map(({ values }) => values ?? []);
  }

  return {
    async open() {
      const fields = "properties.title,sheets.properties(sheetId,title,sheetType)";
      const answer = (await get("", [["fields", fields]], false)) as {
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
  };
}
