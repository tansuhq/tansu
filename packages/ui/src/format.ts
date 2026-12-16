// The value formats of the declarative spec (docs/ui/declarative-spec.md,
// Formats). Numbers follow the instance's number locale, whatever the UI
// language; month names follow the UI language. Money arrives as a safe
// integer in minor units (ADR 0019).

export const FORMATS = ["money", "money-compact", "percent", "number", "month", "date"] as const;
export type Format = (typeof FORMATS)[number];

export type FormatOptions = {
  /** The instance's number locale, such as `it-IT`. */
  numberLocale: string;
  /** The instance's base currency, ISO 4217. */
  currency: string;
  /** Digits after the decimal point in the currency's minor unit: 2 for EUR, 0 for JPY. */
  currencyExponent: number;
  /** The UI language, for month names. */
  language: string;
  /** `number` and `percent`: digits after the decimal point, 0 to 6. */
  decimals?: number;
};

export const MISSING = "—";
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DATE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function decimalsOf(
  options: FormatOptions,
  fallback?: number,
): { minimumFractionDigits?: number; maximumFractionDigits?: number } {
  const decimals = options.decimals ?? fallback;
  if (decimals === undefined) return {};
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 6) throw new RangeError("format: decimals is 0 to 6");
  return { minimumFractionDigits: options.decimals === undefined ? 0 : decimals, maximumFractionDigits: decimals };
}

function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError("format: expected a number");
  return value;
}

function minor(value: unknown, options: FormatOptions): number {
  if (!Number.isSafeInteger(value)) throw new TypeError("format: money is a safe integer in minor units");
  return (value as number) / 10 ** options.currencyExponent;
}

function utc(value: unknown, pattern: RegExp, name: string): Date {
  const match = typeof value === "string" ? pattern.exec(value) : null;
  const [year, month, day = "1"] = match ? match.slice(1) : [];
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (!match || date.getUTCDate() !== Number(day)) throw new TypeError(`format: expected ${name}`);
  return date;
}

/** `value` as the spec's `format` shows it; a dash for null or undefined. */
export function formatValue(format: Format, value: unknown, options: FormatOptions): string {
  if (value === null || value === undefined) return MISSING;
  const currency = { style: "currency", currency: options.currency } as const;
  switch (format) {
    case "money":
      return new Intl.NumberFormat(options.numberLocale, {
        ...currency,
        minimumFractionDigits: options.currencyExponent,
        maximumFractionDigits: options.currencyExponent,
      }).format(minor(value, options));
    case "money-compact":
      return new Intl.NumberFormat(options.numberLocale, { ...currency, notation: "compact" }).format(
        minor(value, options),
      );
    case "percent":
      return new Intl.NumberFormat(options.numberLocale, { style: "percent", ...decimalsOf(options, 1) }).format(
        number(value),
      );
    case "number":
      return new Intl.NumberFormat(options.numberLocale, decimalsOf(options)).format(number(value));
    case "month":
      return new Intl.DateTimeFormat(options.language, { month: "short", year: "numeric", timeZone: "UTC" }).format(
        utc(value, MONTH, "YYYY-MM"),
      );
    case "date":
      return new Intl.DateTimeFormat(options.numberLocale, {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        timeZone: "UTC",
      }).format(utc(value, DATE, "YYYY-MM-DD"));
  }
}
