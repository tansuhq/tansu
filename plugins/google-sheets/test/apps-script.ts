import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import type { Cell } from "@tansuhq/sdk/tabular";
import { ID } from "./fake.ts";

// An invented Google that runs the very script the user would paste, over an
// invented spreadsheet, and answers as a web app does: with a redirect to
// the address where the result waits.

export const EXEC = "https://script.google.com/macros/s/AInventedDeploymentIdentifier/exec";
const ECHO = "https://script.googleusercontent.com/macros/echo?user_content_key=once";

export function appsScript(tabs: Record<string, (Cell | Date)[][]>, id = ID) {
  const state = {
    /** The published text; null when nothing is. */
    script: null as string | null,
    asked: [] as { url: string; method: string; body: string }[],
    /** Answers in place of the script. */
    instead: null as (() => Response) | null,
  };
  let result = "";
  const book = {
    getId: () => id,
    getName: () => "Household",
    getSpreadsheetTimeZone: () => "Europe/Rome",
    getSheets: () => [
      ...Object.keys(tabs).map((title, i) => ({
        getType: () => "GRID",
        getSheetId: () => i,
        getName: () => title,
      })),
      { getType: () => "OBJECT", getSheetId: () => 99, getName: () => "A chart" },
    ],
    getSheetByName: (title: string) =>
      Object.hasOwn(tabs, title) ? { getDataRange: () => ({ getValues: () => tabs[title] }) } : null,
  };
  const google = {
    SpreadsheetApp: { getActiveSpreadsheet: () => book, SheetType: { GRID: "GRID" } },
    ContentService: {
      MimeType: { JSON: "json" },
      createTextOutput: (text: string) => ({ setMimeType: () => text }),
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "sha256" },
      // Apps Script gives bytes from -128 to 127.
      computeDigest: (_algorithm: string, text: string) => [
        ...new Int8Array(createHash("sha256").update(text).digest()),
      ],
      formatDate: (date: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(date),
    },
  };
  const transport = async (request: Request) => {
    state.asked.push({ url: request.url, method: request.method, body: await request.text() });
    if (request.url === ECHO) return new Response(result);
    if (state.instead) return state.instead();
    if (request.url !== EXEC || state.script === null) return new Response("<html>", { status: 404 });
    const contents = state.asked.at(-1)?.body;
    result = runInNewContext(`${state.script};doPost(event)`, { ...google, event: { postData: { contents } } });
    return Response.redirect(ECHO);
  };
  return { state, transport };
}
