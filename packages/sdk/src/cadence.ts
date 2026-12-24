// When a scheduled job runs (docs/plugin-api.md, Scheduled jobs). Shared by
// the core's scheduler and the SDK harness so a plugin's tests and a server
// agree on every run. Times are wall-clock times in the instance's time
// zone; the arithmetic uses Intl only, so it runs wherever the core runs.

export type Cadence =
  /** Every hour, at `minute` past the hour in the instance's time zone (default 0). */
  | { every: "hour"; minute?: number }
  /** Every day at `at` ("HH:MM", 24-hour) in the instance's time zone. */
  | { every: "day"; at: string }
  /** Every week on `weekday` (1 Monday to 7 Sunday, as ISO 8601 counts) at `at`. */
  | { every: "week"; weekday: number; at: string }
  /** Every month on `day` (1-31; the month's last day when it is shorter) at `at`. */
  | { every: "month"; day: number; at: string };

export type CheckedCadence =
  | { every: "hour"; minute: number }
  | { every: "day"; at: string }
  | { every: "week"; weekday: number; at: string }
  | { every: "month"; day: number; at: string };

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const JOB_NAME = /^[a-z][a-z0-9-]{0,47}$/;

const integerIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

/** The cadence as given, checked, with the hourly minute filled in; a TypeError says what is wrong. */
export function checkCadence(cadence: unknown): CheckedCadence {
  const c = cadence as Record<string, unknown> | null;
  if (typeof c !== "object" || c === null) throw new TypeError("a cadence is an object with `every`");
  const time = () => {
    if (typeof c.at !== "string" || !TIME.test(c.at)) throw new TypeError('`at` is a 24-hour "HH:MM" time');
    return c.at;
  };
  switch (c.every) {
    case "hour": {
      const minute = c.minute ?? 0;
      if (!integerIn(minute, 0, 59)) throw new TypeError("`minute` is a whole number from 0 to 59");
      return { every: "hour", minute };
    }
    case "day":
      return { every: "day", at: time() };
    case "week":
      if (!integerIn(c.weekday, 1, 7)) throw new TypeError("`weekday` is a whole number from 1 (Monday) to 7 (Sunday)");
      return { every: "week", weekday: c.weekday, at: time() };
    case "month":
      if (!integerIn(c.day, 1, 31)) throw new TypeError("`day` is a whole number from 1 to 31");
      return { every: "month", day: c.day, at: time() };
    default:
      throw new TypeError('`every` is "hour", "day", "week" or "month"');
  }
}

/** A job's name: kebab-case, starting with a letter, at most 48 characters. */
export function checkJobName(name: unknown): string {
  if (typeof name !== "string" || !JOB_NAME.test(name))
    throw new TypeError("a job name is kebab-case, starts with a letter and has at most 48 characters");
  return name;
}

type WallClock = { year: number; month: number; day: number; hour: number; minute: number };

const formats = new Map<string, Intl.DateTimeFormat>();
function wallClock(instant: number, timeZone: string): WallClock {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    formats.set(timeZone, format);
  }
  const parts: Record<string, number> = {};
  for (const part of format.formatToParts(instant)) if (part.type !== "literal") parts[part.type] = Number(part.value);
  return {
    year: parts.year as number,
    month: parts.month as number,
    day: parts.day as number,
    hour: parts.hour as number,
    minute: parts.minute as number,
  };
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const asUtc = (w: WallClock) => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
/** The zone's offset at `instant`, in milliseconds, to the minute. */
const offsetAt = (instant: number, timeZone: string) =>
  asUtc(wallClock(instant, timeZone)) - Math.floor(instant / MINUTE) * MINUTE;
const sameClock = (a: WallClock, b: WallClock) =>
  a.year === b.year && a.month === b.month && a.day === b.day && a.hour === b.hour && a.minute === b.minute;

/**
 * The instant a wall-clock time names in `timeZone`, as Temporal's
 * "compatible" disambiguation picks it: the earlier of two in a repeated
 * hour, and, for a time skipped by a change, the time shifted forward by the
 * gap. Assumes at most one offset change within a day either side.
 */
export function zonedInstant(clock: WallClock, timeZone: string): Date {
  const local = asUtc(clock);
  const before = offsetAt(local - DAY, timeZone);
  const after = offsetAt(local + DAY, timeZone);
  const valid = [local - before, local - after].filter((t) => sameClock(wallClock(t, timeZone), clock));
  return new Date(valid.length ? Math.min(...valid) : local - before);
}

/** 1 Monday to 7 Sunday. */
const isoWeekday = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7;
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The first run of `cadence` strictly after `after`, in `timeZone`. */
export function nextRun(cadence: Cadence, after: Date, timeZone: string): Date {
  const checked = checkCadence(cadence);
  const from = after.getTime();
  if (checked.every === "hour") {
    // Real minutes, not wall-clock ones: an hour repeated by DST runs twice,
    // a skipped one not at all, and a half-hour zone runs on its own minute.
    let t = Math.floor(from / MINUTE) * MINUTE + MINUTE;
    for (let i = 0; i < 4; i++) {
      const wait = (checked.minute - wallClock(t, timeZone).minute + 60) % 60;
      if (wait === 0) return new Date(t);
      t += wait * MINUTE;
    }
    return new Date(t);
  }
  const [hour, minute] = checked.at.split(":").map(Number) as [number, number];
  const start = wallClock(from, timeZone);
  // Walk local dates from today: a day cadence takes each, a week one
  // those on its weekday, a month one the matching day of each month, until a run falls after `from`.
  for (let i = 0; i < 3; i++) {
    const year = start.year + Math.floor((start.month - 1 + i) / 12);
    const month = ((start.month - 1 + i) % 12) + 1;
    const days =
      checked.every === "month"
        ? [Math.min(checked.day, daysIn(year, month))]
        : Array.from({ length: daysIn(year, month) }, (_, d) => d + 1).filter(
            (d) =>
              (i > 0 || d >= start.day) && (checked.every !== "week" || isoWeekday(year, month, d) === checked.weekday),
          );
    for (const day of days) {
      const run = zonedInstant({ year, month, day, hour, minute }, timeZone);
      if (run.getTime() > from) return run;
    }
  }
  throw new Error(`no run of ${JSON.stringify(cadence)} after ${after.toISOString()}`);
}
