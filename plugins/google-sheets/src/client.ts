import type { Cell } from "@tansuhq/sdk/tabular";

// What the rest of the plugin knows of a spreadsheet (ADR 0025): the Sheets
// API is one implementation, and a script in the sheet may be another.

export type Tab = {
  /** Google's own number for the tab: it survives a new name. */
  id: number;
  title: string;
};
export type Spreadsheet = { title: string; tabs: Tab[] };

export interface SheetClient {
  /** The spreadsheet's name and its tabs, in their order. */
  open(): Promise<Spreadsheet>;
  /**
   * The cells of each tab named, in one request. Numbers and dates come as
   * numbers, whatever the sheet's locale shows. A tab that is gone fails
   * the whole request, so `open` comes first.
   */
  read(titles: readonly string[]): Promise<Cell[][][]>;
}

/** What a tab of Tansu's holds: a `date` is `YYYY-MM-DD`, and so is a `month`, shown without its day. */
export type OwnTab = {
  /** The tab's number, chosen by Tansu. */
  id: number;
  title: string;
  /** Not in the spreadsheet yet. */
  isNew: boolean;
  columns: { title: string; kind: "date" | "month" | "money" | "text" }[];
  rows: (string | number | null)[][];
};

/** A way in that may also write, asked for only where the user wants a copy of Tansu's data. */
export interface SheetWriter extends Pick<SheetClient, "open"> {
  /** Whether any cell of these tabs is a formula. */
  hasFormula(titles: readonly string[]): Promise<boolean>;
  /** Makes each tab hold these rows and nothing else, as values and never as formulas; a new one is protected. */
  write(tabs: readonly OwnTab[]): Promise<void>;
}

/** Why a sheet could not be read, as the page says it (`google-sheets:problems.<code>`). */
export const SHEET_PROBLEMS = [
  /** Nobody gave the plugin a way in, or Google refuses the one it has. */
  "credentials",
  /** The Sheets API is not switched on in the Google Cloud project. */
  "api_disabled",
  /** The sheet exists, or not, but this account may not open it. */
  "not_shared",
  /** This account may read the sheet, but not write to it. */
  "not_editor",
  "not_found",
  /** An Excel file kept in Drive: it opens there, but the API does not read it. */
  "not_a_sheet",
  "no_tab",
  /** The script in the sheet (ADR 0025): it is not published for Tansu to reach, or not there any more. */
  "script_access",
  "script_gone",
  /** It has another secret, or is of another version: the user publishes the text again. */
  "script_secret",
  "script_version",
  "quota",
  "unavailable",
  "too_large",
  "bad_answer",
] as const;
export type SheetProblem = (typeof SHEET_PROBLEMS)[number];

/** Says which problem it was and nothing else: no address, no cell, no credential reaches a log. */
export class SheetError extends Error {
  readonly problem: SheetProblem;
  constructor(problem: SheetProblem) {
    super(`the sheet could not be read: ${problem}`);
    this.name = "SheetError";
    this.problem = problem;
  }
}

/** The spreadsheet's id in a link copied from the browser, or the id itself. */
export function spreadsheetId(text: string): string | null {
  const link = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{20,200})(?:[/?#]|$)/.exec(
    text.trim(),
  );
  return link?.[1] ?? /^[\w-]{20,200}$/.exec(text.trim())?.[0] ?? null;
}

/** A link that opens the spreadsheet, on a tab when one is given. */
export const sheetUrl = (id: string, tab?: number): string =>
  `https://docs.google.com/spreadsheets/d/${id}/edit${tab === undefined ? "" : `#gid=${tab}`}`;
