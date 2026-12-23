import { IsoDateSchema, type Money, type Precision, type Rate, roundMinor } from "@tansuhq/contracts";

// What a person wrote in a file or a sheet, as the values contracts carry.
// Every reader answers `null` for an empty cell, which is no value, and
// `undefined` for one it cannot read: the caller reports it. Nothing here
// guesses. A text with two readings is one it cannot read.

/** A cell as a CSV file (text) or the Sheets API (text, numbers, booleans) gives it. */
export type Cell = string | number | boolean | null | undefined;
export type Reading<T> = T | null | undefined;

/** How the source writes numbers, and days when the year comes last. */
export type Notation = { decimal: "," | "."; dates: "dmy" | "mdy" };

/** True for a cell nobody wrote in. */
export const isBlank = (cell: Cell): boolean =>
  cell === null || cell === undefined || (typeof cell === "string" && cell.trim() === "");

/** The notation of a locale, such as `it-IT`: what a source is taken to use until the user says otherwise. */
export function notationOf(locale: string): Notation {
  const decimal = new Intl.NumberFormat(locale).formatToParts(1.5).find(({ type }) => type === "decimal")?.value;
  const parts = new Intl.DateTimeFormat(locale).formatToParts(0).map(({ type }) => type);
  return {
    decimal: decimal === "," ? "," : ".",
    dates: parts[0] === "month" ? "mdy" : "dmy",
  };
}

type Decimal = { negative: boolean; whole: string; fraction: string };

const DASHES = /[‐-―−]/g;
/** A currency's symbol or its code, at either end. */
const CURRENCY = /^(?:\p{Sc}|[A-Z]{3}(?![A-Za-z]))|(?:\p{Sc}|(?<![A-Za-z])[A-Z]{3})$/gu;

/** A written number's digits, exact. `(12)` and `12-` are negative, as accounts write them; a dash alone is zero. */
function readDecimal(text: string, decimal: Notation["decimal"]): Decimal | undefined {
  let rest = text.replace(DASHES, "-").trim();
  const inParentheses = /^\((.*)\)$/.exec(rest);
  if (inParentheses) rest = inParentheses[1] as string;
  // The sign may come before or after the symbol: "-€ 3", "€ -3", "3- €".
  const signs = /^([-+]?)(.*?)([-+]?)$/s;
  const outer = signs.exec(rest.trim()) as RegExpExecArray;
  const inner = signs.exec((outer[2] as string).trim().replace(CURRENCY, "").trim()) as RegExpExecArray;
  const found = [outer[1], outer[3], inner[1], inner[3]].filter(Boolean);
  if (found.length > (inParentheses ? 0 : 1)) return undefined;
  const body = (inner[2] as string).trim();
  if (body === "") return found[0] === "-" ? { negative: false, whole: "0", fraction: "" } : undefined;
  const groups = decimal === "," ? "[.\\s'’]" : "[,\\s'’]";
  const number = new RegExp(`^(\\d{1,3}(?:(${groups})\\d{3})(?:\\2\\d{3})*|\\d*)(?:\\${decimal}(\\d*))?$`).exec(body);
  const whole = number?.[1]?.replace(/\D/g, "") ?? "";
  const fraction = number?.[3] ?? "";
  if (!number || whole + fraction === "") return undefined;
  return { negative: found[0] === "-" || inParentheses !== null, whole: whole || "0", fraction };
}

const toNumber = ({ negative, whole, fraction }: Decimal) => {
  const value = Number(`${whole}.${fraction || "0"}`);
  return negative && value !== 0 ? -value : value;
};

/** A plain number: units of an instrument, for one. */
export function readNumber(cell: Cell, { decimal }: Notation): Reading<number> {
  if (isBlank(cell)) return null;
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : undefined;
  if (typeof cell !== "string") return undefined;
  const read = readDecimal(cell, decimal);
  return read && toNumber(read);
}

/**
 * Money, from major units to minor ones, digit by digit. More decimals than
 * the currency has are rounded, except in `1,234` read with a decimal comma:
 * more likely thousands in the other notation than a tenth of a cent.
 */
export function readMoney(cell: Cell, { decimal }: Notation, exponent: number): Reading<Money> {
  if (isBlank(cell)) return null;
  if (typeof cell === "number") return safely(() => roundMinor(cell * 10 ** exponent));
  if (typeof cell !== "string") return undefined;
  const read = readDecimal(cell, decimal);
  if (!read) return undefined;
  const { negative, whole, fraction } = read;
  if (fraction.length === 3 && exponent !== 3 && /^[1-9]\d{0,2}$/.test(whole)) return undefined;
  const minor =
    Number(whole + fraction.slice(0, exponent).padEnd(exponent, "0")) + ((fraction[exponent] ?? "0") >= "5" ? 1 : 0);
  if (!Number.isSafeInteger(minor)) return undefined;
  return negative && minor !== 0 ? -minor : minor;
}

function safely<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** A rate: `12,5%` is 0.125. Without the sign, the number is the rate itself, as a sheet stores a percentage. */
export function readRate(cell: Cell, notation: Notation): Reading<Rate> {
  const percent = typeof cell === "string" ? /^(.*)%$/s.exec(cell.trim()) : null;
  if (!percent) return readNumber(cell, notation);
  const value = readNumber(percent[1], notation);
  return value == null ? undefined : value / 100;
}

// In calendar order, in the languages the shell has. Three letters are enough to tell them apart.
const MONTHS = [
  ["january", "gennaio"],
  ["february", "febbraio"],
  ["march", "marzo"],
  ["april", "aprile"],
  ["may", "maggio"],
  ["june", "giugno"],
  ["july", "luglio"],
  ["august", "agosto"],
  ["september", "settembre"],
  ["october", "ottobre"],
  ["november", "novembre"],
  ["december", "dicembre"],
];
const monthNamed = (word: string): number =>
  word.length < 3 ? 0 : MONTHS.findIndex((names) => names.some((name) => name.startsWith(word.toLowerCase()))) + 1;

export type ReadDate = { date: string; precision: Precision };

const pad = (value: number | string, length: number) => String(value).padStart(length, "0");
/** The two-digit years a household writes: 1970 to 2069. */
const fullYear = (year: string) => (year.length === 2 ? (Number(year) < 70 ? "20" : "19") + year : year);

function real(year: string, month: number | string, day?: string): ReadDate | undefined {
  const date = `${pad(fullYear(year), 4)}-${pad(month, 2)}-${pad(day ?? 1, 2)}`;
  return IsoDateSchema.safeParse(date).success ? { date, precision: day === undefined ? "month" : "day" } : undefined;
}

/** Day 0 of a sheet's dates, which are numbers of days, and the days taken for dates: 1927 to 2119. */
const EPOCH = Date.UTC(1899, 11, 30);
const DAY = 24 * 60 * 60 * 1000;
const SERIALS = { from: 10_000, to: 80_000 };

/** A date and its time take less. */
const LONGEST = 60;
/** A time of day after the date: it says nothing a contract keeps. */
const TIME = /(?:T|,? )\d{1,2}[:.]\d{2}(?:[:.]\d{2}(?:[.,]\d{1,9})?)? ?(?:Z|[AaPp]\.?[Mm]\.?|[+-]\d{2}:?\d{2})?$/;

/**
 * A day, or a month when that is all the cell says. `notation.dates` settles
 * `01/02/2030`; a year in front, or a month by its name, needs no settling.
 */
export function readDate(cell: Cell, { dates }: Pick<Notation, "dates">): Reading<ReadDate> {
  if (isBlank(cell)) return null;
  if (typeof cell === "number") {
    if (!(cell >= SERIALS.from && cell < SERIALS.to)) return undefined;
    return { date: new Date(EPOCH + Math.floor(cell) * DAY).toISOString().slice(0, 10), precision: "day" };
  }
  if (typeof cell !== "string") return undefined;
  if (cell.length > LONGEST) return undefined;
  const text = cell.trim().replace(/\s+/g, " ").replace(TIME, "");
  const parts = text.split(/[\s,./-]+/).filter(Boolean);
  const [a = "", b = "", c = ""] = parts;
  const numbers = parts.every((part) => /^\d+$/.test(part));
  if (parts.length === 2) {
    if (numbers && /^\d{4}$/.test(a) && b.length <= 2) return real(a, b);
    if (numbers && /^\d{4}$/.test(b) && a.length <= 2) return real(b, a);
    const [name, year] = /^\d/.test(a) ? [b, a] : [a, b];
    return /^(\d{2}|\d{4})$/.test(year) && monthNamed(name) ? real(year, monthNamed(name)) : undefined;
  }
  if (parts.length !== 3) return undefined;
  if (/^\d{4}$/.test(a)) {
    const month = /^\d{1,2}$/.test(b) ? b : monthNamed(b);
    return month && /^\d{1,2}$/.test(c) ? real(a, month, c) : undefined;
  }
  if (!/^(\d{2}|\d{4})$/.test(c)) return undefined;
  if (numbers) {
    if (a.length > 2 || b.length > 2) return undefined;
    return dates === "dmy" ? real(c, b, a) : real(c, a, b);
  }
  const [day, name] = /^\d/.test(a) ? [a, b] : [b, a];
  return /^\d{1,2}$/.test(day) && monthNamed(name) ? real(c, monthNamed(name), day) : undefined;
}

/** The month a cell names, or the one its day is in. */
export function readMonth(cell: Cell, notation: Pick<Notation, "dates">): Reading<string> {
  const read = readDate(cell, notation);
  return read ? read.date.slice(0, 7) : read;
}
