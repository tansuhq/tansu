// What moves with the calendar in the state pension: when it can start, and
// what a euro of contributions is worth then. Decreed up to 2028; beyond,
// projected from public figures only (docs/rules.md names each source).

/**
 * Months added to the ages and to the contribution years, by the first year
 * they hold: decreed for 2027 and 2028, then the State's own projection
 * (Ragioneria Generale dello Stato, report no. 27, 2026), which gives one
 * figure a decade.
 */
const ADJUSTMENTS: readonly [year: number, months: number][] = [
  [2026, 0],
  [2027, 1],
  [2028, 3],
  [2029, 6],
  [2031, 8],
  [2039, 14],
  [2049, 24],
  [2059, 33],
  [2069, 39],
];
/** After the projection's end: its last decade's pace. */
const LATER = 0.6;

/** The life-expectancy adjustment for requirements met in `year`, in months. */
export function adjustmentMonths(year: number): number {
  if (year <= 2026) return 0;
  // From 2029 on it moves every two years.
  const from = year < 2029 ? year : year - ((year - 2029) % 2);
  const next = ADJUSTMENTS.findIndex(([known]) => known > from);
  const [year0, months0] = ADJUSTMENTS.at(next < 0 ? -1 : next - 1) as [number, number];
  const [year1, months1] = ADJUSTMENTS[next] ?? [year0 + 10, months0 + 10 * LATER];
  return Math.floor(months0 + ((months1 - months0) * (from - year0)) / (year1 - year0));
}

const FIRST_AGE = 57;
/** Decree of 20 November 2024, for pensions that start in 2025 and 2026: percent, from age 57 to 71. */
const COEFFICIENTS_2025 = [
  4.204, 4.308, 4.419, 4.536, 4.661, 4.795, 4.936, 5.088, 5.25, 5.423, 5.608, 5.808, 6.024, 6.258, 6.51,
];
/** Decree of 16 October 2026, for pensions that start in 2027 and 2028. */
const COEFFICIENTS_2027 = [
  4.153, 4.254, 4.361, 4.475, 4.596, 4.725, 4.863, 5.009, 5.166, 5.334, 5.514, 5.707, 5.914, 6.139, 6.382,
];
/** How a year of longer lives lowered the coefficient at 65 between the decrees for 2013 and for 2027. */
const YEARLY_DECAY = (5.166 / 5.435) ** (1 / 14);

/** The share of the contributions one pension year pays, for a pension that starts in `year` at `ageMonths`. */
export function coefficient(ageMonths: number, year: number): number {
  const table = year < 2027 ? COEFFICIENTS_2025 : COEFFICIENTS_2027;
  // The law interpolates between birthdays by the month, and has no coefficient past the last age.
  const position = Math.min(table.length - 1, Math.max(0, ageMonths / 12 - FIRST_AGE));
  const low = table[Math.floor(position)] as number;
  const high = table[Math.ceil(position)] as number;
  const percent = low + (high - low) * (position - Math.floor(position));
  const elapsed = year < 2029 ? 0 : 2 * Math.floor((year - 2027) / 2);
  return (percent / 100) * YEARLY_DECAY ** elapsed;
}
