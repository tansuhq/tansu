import { type HttpFetch, HttpLimitError } from "@tansuhq/sdk";
import type { Cell } from "@tansuhq/sdk/tabular";
import { BRIDGE_VERSION } from "./bridge-script.ts";
import { type SheetClient, SheetError, type Spreadsheet } from "./client.ts";

// The sheet client over the script in the user's spreadsheet (ADR 0025).

const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

/** The address of a published script, or null when the text is not one. */
export const scriptUrl = (text: string): string | null =>
  /^https:\/\/script\.google\.com\/macros\/s\/[\w-]{20,200}\/exec$/.exec(text.trim())?.[0] ?? null;

type Answer = { tansu?: unknown; problem?: unknown; id?: unknown; title?: unknown; tabs?: unknown; tables?: unknown };

export type BridgeOptions = { url: string; secret: string; fetch: HttpFetch };
export type Bridge = Omit<SheetClient, "open"> & { open(): Promise<Spreadsheet & { id: string }> };

export function bridgeClient({ url, secret, fetch }: BridgeOptions): Bridge {
  const limits = { timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES };

  /** Google answers with the address where the result waits: followed once, to that host only, without the secret. */
  async function send(body: string): Promise<Response> {
    const first = await fetch(url, {
      ...limits,
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      redirect: "manual",
    });
    if (first.status < 300 || first.status > 399) return first;
    const next = URL.parse(first.headers.get("location") ?? "");
    // Anywhere else is Google's sign-in: the script was not published for anyone who has the address.
    if (next?.protocol !== "https:" || next.host !== "script.googleusercontent.com")
      throw new SheetError("script_access");
    return fetch(next, { ...limits, redirect: "error" });
  }

  async function ask(request: { read?: readonly string[] }): Promise<Answer> {
    try {
      const response = await send(JSON.stringify({ secret, ...request }));
      if (response.status === 401 || response.status === 403) throw new SheetError("script_access");
      if (response.status === 404) throw new SheetError("script_gone");
      if (response.status === 429) throw new SheetError("quota");
      if (!response.ok) throw new SheetError("unavailable");
      const answer = JSON.parse(await response.text()) as Answer | null;
      if (typeof answer?.tansu !== "number") throw new SheetError("bad_answer");
      if (answer.tansu !== BRIDGE_VERSION) throw new SheetError("script_version");
      if (answer.problem === "secret") throw new SheetError("script_secret");
      return answer;
    } catch (error) {
      if (error instanceof SheetError) throw error;
      if (error instanceof HttpLimitError) throw new SheetError("too_large");
      // Google's own page about a script that failed is HTML, not an answer.
      throw new SheetError(error instanceof SyntaxError ? "bad_answer" : "unavailable");
    }
  }

  return {
    async open() {
      const { id, title, tabs } = await ask({});
      const isTab = (tab: unknown): tab is Spreadsheet["tabs"][number] => {
        const { id, title } = (tab ?? {}) as Record<string, unknown>;
        return Number.isSafeInteger(id) && typeof title === "string";
      };
      if (typeof id !== "string" || typeof title !== "string" || !Array.isArray(tabs) || !tabs.every(isTab))
        throw new SheetError("bad_answer");
      return { id, title, tabs: tabs.map(({ id, title }) => ({ id, title })) };
    },

    async read(titles) {
      if (titles.length === 0) return [];
      const { tables } = await ask({ read: titles });
      if (!Array.isArray(tables) || tables.length !== titles.length) throw new SheetError("bad_answer");
      return tables.map((rows: unknown) => {
        if (rows === null) throw new SheetError("no_tab");
        if (!Array.isArray(rows) || !rows.every(Array.isArray)) throw new SheetError("bad_answer");
        return rows as Cell[][];
      });
    },
  };
}
