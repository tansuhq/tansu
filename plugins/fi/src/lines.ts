import type { Trajectory } from "./trajectory.ts";

// Rows for the charts, shared by the page and the Home widget. Types are its
// only imports: the page's bundle takes this file whole.

/** More points than this look the same and draw slower; the last one always stays. */
const MAX_POINTS = 400;
export function thin<T>(rows: readonly T[], most = MAX_POINTS): T[] {
  const step = Math.ceil(rows.length / most);
  return rows.filter((_, i) => i % step === 0 || i === rows.length - 1);
}

/** The values of `rows` under each key, as a chart's data has them. */
export const columns = <T extends object>(rows: readonly T[], keys: readonly (keyof T & string)[]) =>
  keys.map((key) => ({ key, values: rows.map((row) => row[key] as number | null) }));

/** What can be spent so far, at today's pace from here on, and the target. */
export function trajectoryLines({ months }: Pick<Trajectory, "months">) {
  const joint = months.findLastIndex(({ projected }) => !projected);
  const rows = thin(
    months.map(({ month, investable, target, projected }, i) => ({
      month,
      target,
      investable: projected ? null : investable,
      // The last actual month belongs to both lines, so that they meet.
      projection: i >= joint ? investable : null,
    })),
  );
  return { x: rows.map(({ month }) => month), series: columns(rows, ["investable", "projection", "target"]) };
}
