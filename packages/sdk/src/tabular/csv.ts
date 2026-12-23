// Delimited text to rows of cells (RFC 4180, and what programs write instead).

const DELIMITERS = [",", ";", "\t", "|"] as const;
export type Delimiter = (typeof DELIMITERS)[number];

/** Rows that decide the delimiter. */
const SAMPLE = 50;

/** A file's bytes as text: UTF-8, or the Windows encoding older programs write. */
export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * The rows of a delimited text, `limit` at most. A quote opens a quoted cell
 * only at the cell's start; elsewhere it is a character, as in `5" pipe`.
 */
function split(text: string, delimiter: string, limit = Number.POSITIVE_INFINITY): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (at < text.length && rows.length < limit) {
    let cell = "";
    if (text[at] === '"') {
      at++;
      for (;;) {
        const quote = text.indexOf('"', at);
        if (quote < 0) {
          cell += text.slice(at);
          at = text.length;
          break;
        }
        cell += text.slice(at, quote);
        at = quote + 1;
        if (text[at] !== '"') break;
        cell += '"';
        at++;
      }
    }
    const start = at;
    while (at < text.length && text[at] !== delimiter && text[at] !== "\n" && text[at] !== "\r") at++;
    row.push(cell + text.slice(start, at));
    if (text[at] === delimiter) {
      at++;
      // The text ends right after a delimiter: one more cell, an empty one.
      if (at < text.length) continue;
      row.push("");
    } else at += text.startsWith("\r\n", at) ? 2 : 1;
    rows.push(row);
    row = [];
  }
  return rows;
}

/** The delimiter that cuts the first rows into the most cells, the same number in most of them. */
function findDelimiter(text: string): Delimiter {
  let best: Delimiter = ",";
  let most = 0;
  for (const delimiter of DELIMITERS) {
    const widths = new Map<number, number>();
    for (const { length } of split(text, delimiter, SAMPLE)) widths.set(length, (widths.get(length) ?? 0) + 1);
    const score = Math.max(0, ...[...widths].map(([width, rows]) => (width - 1) * rows));
    if (score > most) {
      best = delimiter;
      most = score;
    }
  }
  return best;
}

/** Reads a delimited text; without a `delimiter` it finds the one in use. */
export function parseCsv(
  text: string,
  delimiter: Delimiter = findDelimiter(text),
): { delimiter: Delimiter; rows: string[][] } {
  return { delimiter, rows: split(text, delimiter) };
}
