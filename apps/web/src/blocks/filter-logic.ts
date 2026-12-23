import type { PageFilter } from "@tansuhq/ui/spec";

// A page's filters (docs/ui/declarative-spec.md, page), apart from React.
// Their values live in the query string under each reference's name, so a
// link to a page keeps them: absent is the default, empty is no filter.

/** A filter's value by reference: `period.from`, `category.value`. An unset one is absent. */
export type FilterValues = Record<string, string>;

const MONTH = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth = (text: string): boolean => MONTH.test(text);
const MAX_VALUE = 256;

/** The day it is at `now` in the instance's time zone, `YYYY-MM-DD`. */
export function currentDay(now: Date, timeZone: string): string {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const parts = format.formatToParts(now);
  const part = (type: string) => parts.find((each) => each.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** The month it is at `now` in the instance's time zone, `YYYY-MM`. */
export const currentMonth = (now: Date, timeZone: string): string => currentDay(now, timeZone).slice(0, 7);

/** The month `count` months before `month`. */
function monthsBefore(month: string, count: number): string {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1 - count;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

function readRange(filter: Extract<PageFilter, { input: "month-range" }>, query: URLSearchParams, month: string) {
  const [from, to] = [query.get(`${filter.id}.from`), query.get(`${filter.id}.to`)];
  const last = filter.default?.last;
  const start = last === undefined ? { from: "", to: "" } : { from: monthsBefore(month, last - 1), to: month };
  const read = (text: string | null, fallback: string) =>
    text === null || (text !== "" && !isMonth(text)) ? fallback : text;
  const range = { from: read(from, start.from), to: read(to, start.to) };
  // A range that ends before it starts is a mistyped link.
  return range.from && range.to && range.from > range.to ? start : range;
}

function readChoice(filter: Extract<PageFilter, { input: "select" }>, query: URLSearchParams): string {
  const start = filter.default === undefined ? "" : String(filter.default);
  const text = query.get(`${filter.id}.value`);
  if (text === null || text.length > MAX_VALUE) return start;
  // Loaded options are not known yet: the endpoint answers an unknown value.
  const known = !Array.isArray(filter.options) || filter.options.some(({ value }) => String(value) === text);
  return text === "" || known ? text : start;
}

/** Every filter's value from the query string, invalid ones back to their default; `month` is the current one. */
export function readFilters(filters: readonly PageFilter[], search: string, month: string): FilterValues {
  const query = new URLSearchParams(search);
  const values: FilterValues = {};
  const set = (ref: string, value: string) => {
    if (value !== "") values[ref] = value;
  };
  for (const filter of filters) {
    if (filter.input === "month-range") {
      const range = readRange(filter, query, month);
      set(`${filter.id}.from`, range.from);
      set(`${filter.id}.to`, range.to);
    } else set(`${filter.id}.value`, readChoice(filter, query));
  }
  return values;
}

/**
 * The query string after the user sets `ref` to `value`. The whole filter is
 * written, defaults included, so that the link says what the page shows; the
 * other end of a range follows one that passes it.
 */
export function withFilter(
  filters: readonly PageFilter[],
  search: string,
  month: string,
  ref: string,
  value: string,
): string {
  const values: FilterValues = { ...readFilters(filters, search, month), [ref]: value };
  const [id = "", part] = ref.split(".");
  const query = new URLSearchParams(search);
  if (part === "value") query.set(ref, value);
  else {
    const other = `${id}.${part === "from" ? "to" : "from"}`;
    const kept = values[other] ?? "";
    const passed = value !== "" && kept !== "" && (part === "from" ? value > kept : value < kept);
    query.set(ref, value);
    query.set(other, passed ? value : kept);
  }
  return `?${query}`;
}
