// Month arithmetic for the page: the contracts package has it too, but would
// bring its schemas into the page's bundle.

const index = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

/** `YYYY-MM`, `count` months after `month`. */
export function addMonths(month: string, count: number): string {
  const at = index(month) + count;
  return `${String(Math.floor(at / 12)).padStart(4, "0")}-${String((at % 12) + 1).padStart(2, "0")}`;
}

/** How many months `to` is after `from`. */
export const monthsBetween = (from: string, to: string): number => index(to) - index(from);
