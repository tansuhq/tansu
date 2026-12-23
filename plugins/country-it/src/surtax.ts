import type { TaxBand } from "@tansuhq/contracts";
import { euro } from "./euro.ts";

// The regional and municipal surtaxes change with where one lives, so the
// user copies their bands in: one a line, `15000: 1.23` for the income up to
// 15,000 euro at 1.23%, and a last line with a rate alone for all the rest.

const LINE = /^\s*(?:(\d{1,9}(?:[.,]\d{1,2})?)\s*:\s*)?(\d{1,2}(?:[.,]\d{1,4})?)\s*%?\s*$/;
const number = (text: string) => Number(text.replace(",", "."));

/** The bands the lines describe; null when there are none, `"invalid"` when they are not a scale. */
export function readSurtax(lines: unknown): TaxBand[] | null | "invalid" {
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const bands: TaxBand[] = [];
  for (const [index, line] of lines.entries()) {
    const [, upTo, rate] = LINE.exec(String(line)) ?? [];
    const last = index === lines.length - 1;
    if (rate === undefined || (upTo === undefined) !== last) return "invalid";
    const top = upTo === undefined ? null : euro(number(upTo));
    if (top !== null && top <= (bands.at(-1)?.upTo ?? 0)) return "invalid";
    bands.push({ upTo: top, rate: number(rate) / 100 });
  }
  return bands;
}
