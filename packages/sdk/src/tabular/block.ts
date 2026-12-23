import { nameKey } from "../rows.ts";
import { columnsOf } from "./mapping.ts";
import { type Cell, isBlank, readDate } from "./values.ts";

// A block of labels, each with its value on the right, anywhere in a tab.
// Labels are found by their text, so a block that moves is still read.

/** A label of the block; `name` is what a mapping calls it, `Cash (2)` for the second `Cash`. */
export type Label = { name: string; value: Cell /** The row it is in, from 1. */; line: number };

/** Digits with no word around them but a currency: a value, whatever the notation. */
const isFigure = (cell: Cell) =>
  typeof cell === "number" ||
  (typeof cell === "string" && /\d/.test(cell) && !/\p{L}/u.test(cell.replace(/(?<!\p{L})[A-Z]{3}(?!\p{L})/gu, "")));

/**
 * The value of the label at `at`: the cell beside it, whatever it says, or
 * past empty cells one with a figure. A text further on is another label,
 * unless it has digits and nothing beside it: more likely a typo in a value.
 */
function valueBeside(row: readonly Cell[], at: number): Cell {
  const next = row.findIndex((cell, i) => i > at && !isBlank(cell));
  const cell = row[next];
  if (next === -1) return null;
  const typo = typeof cell === "string" && /\d/.test(cell) && isBlank(row[next + 1]);
  return next === at + 1 || isFigure(cell) || typo ? cell : null;
}

const withoutColon = (text: string) => (text.endsWith(":") ? text.slice(0, -1).trimEnd() : text);

/** Every text that could be a label, with what is on its right. */
export function labelsIn(table: readonly (readonly Cell[])[]): Label[] {
  const found = table.flatMap((row, index) =>
    row.flatMap((cell, at) =>
      typeof cell === "string" && !isBlank(cell) && !isFigure(cell)
        ? [{ label: withoutColon(cell.trim()), value: valueBeside(row, at), line: index + 1 }]
        : [],
    ),
  );
  return columnsOf(found.map(({ label }) => label)).map(({ name, index }) => {
    const { value, line } = found[index] as (typeof found)[number];
    return { name, value, line };
  });
}

/** The labels with something to read beside them: a title or a note is a text too, but has no figure. */
export const labelsWithValues = (table: readonly (readonly Cell[])[]): Label[] =>
  labelsIn(table).filter(
    ({ value }) => isFigure(value) || (typeof value === "string" && !!readDate(value, { dates: "dmy" })),
  );

export const findLabel = (labels: readonly Label[], name: string): Label | undefined =>
  labels.find((label) => nameKey(label.name) === nameKey(name));
