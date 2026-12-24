/// <reference lib="esnext.temporal" />
// Temporal (Node 26) is the reference the hand-written zone arithmetic is checked against.
import { describe, expect, it } from "vitest";
import { type Cadence, checkCadence, checkJobName, nextRun, zonedInstant } from "../src/cadence.ts";

const ROME = "Europe/Rome";
const at = (iso: string) => new Date(iso);
const next = (cadence: Cadence, after: string, zone = ROME) => nextRun(cadence, at(after), zone).toISOString();

describe("checkCadence", () => {
  it("accepts the four cadences and fills the hourly minute", () => {
    expect(checkCadence({ every: "hour" })).toEqual({ every: "hour", minute: 0 });
    expect(checkCadence({ every: "hour", minute: 15 })).toEqual({ every: "hour", minute: 15 });
    expect(checkCadence({ every: "day", at: "06:30" })).toEqual({ every: "day", at: "06:30" });
    expect(checkCadence({ every: "week", weekday: 7, at: "06:30" })).toEqual({
      every: "week",
      weekday: 7,
      at: "06:30",
    });
    expect(checkCadence({ every: "month", day: 31, at: "23:59" })).toEqual({ every: "month", day: 31, at: "23:59" });
  });

  it("refuses anything else, saying what is wrong", () => {
    for (const bad of [
      "daily",
      null,
      { every: "year", at: "06:00" },
      { every: "week", at: "06:00" },
      { every: "week", weekday: 0, at: "06:00" },
      { every: "week", weekday: 8, at: "06:00" },
      { every: "week", weekday: 1 },
      { every: "hour", minute: 60 },
      { every: "hour", minute: 1.5 },
      { every: "day" },
      { every: "day", at: "6:30" },
      { every: "day", at: "24:00" },
      { every: "month", day: 0, at: "06:00" },
      { every: "month", day: 32, at: "06:00" },
      { every: "month", at: "06:00" },
    ])
      expect(() => checkCadence(bad), JSON.stringify(bad)).toThrow(TypeError);
  });
});

describe("checkJobName", () => {
  it("takes short kebab-case names only", () => {
    expect(checkJobName("refresh-prices")).toBe("refresh-prices");
    for (const bad of ["", "Refresh", "1st", "a_b", "x".repeat(49), 3])
      expect(() => checkJobName(bad)).toThrow(TypeError);
  });
});

describe("nextRun", () => {
  it("runs hourly at its minute, strictly after the given instant", () => {
    expect(next({ every: "hour", minute: 0 }, "2026-03-10T08:00:00Z")).toBe("2026-03-10T09:00:00.000Z");
    expect(next({ every: "hour", minute: 15 }, "2026-03-10T08:14:59Z")).toBe("2026-03-10T08:15:00.000Z");
    expect(next({ every: "hour", minute: 15 }, "2026-03-10T08:15:00Z")).toBe("2026-03-10T09:15:00.000Z");
  });

  it("runs every real hour across both DST changes in Europe/Rome", () => {
    // 29 March 2026: 02:00 CET becomes 03:00 CEST; 25 October: 03:00 CEST becomes 02:00 CET.
    expect(next({ every: "hour", minute: 0 }, "2026-03-29T00:30:00Z")).toBe("2026-03-29T01:00:00.000Z");
    expect(next({ every: "hour", minute: 0 }, "2026-10-25T00:00:00Z")).toBe("2026-10-25T01:00:00.000Z");
    expect(next({ every: "hour", minute: 0 }, "2026-10-25T01:00:00Z")).toBe("2026-10-25T02:00:00.000Z");
  });

  it("runs hourly on the local minute in a zone with a half-hour offset", () => {
    expect(next({ every: "hour", minute: 0 }, "2026-03-10T08:00:00Z", "Asia/Kolkata")).toBe("2026-03-10T08:30:00.000Z");
  });

  it("runs daily at the local time, which moves in UTC with DST", () => {
    expect(next({ every: "day", at: "06:00" }, "2026-03-28T12:00:00Z")).toBe("2026-03-29T04:00:00.000Z");
    expect(next({ every: "day", at: "06:00" }, "2026-03-27T04:59:00Z")).toBe("2026-03-27T05:00:00.000Z");
    expect(next({ every: "day", at: "06:00" }, "2026-03-27T05:00:00Z")).toBe("2026-03-28T05:00:00.000Z");
  });

  it("moves a time that does not exist forward by the gap, and runs an ambiguous one once", () => {
    // 02:30 does not exist on 29 March in Rome: it runs at 03:30 CEST.
    expect(next({ every: "day", at: "02:30" }, "2026-03-28T12:00:00Z")).toBe("2026-03-29T01:30:00.000Z");
    // 02:30 happens twice on 25 October: the first one, then the next day.
    expect(next({ every: "day", at: "02:30" }, "2026-10-24T12:00:00Z")).toBe("2026-10-25T00:30:00.000Z");
    expect(next({ every: "day", at: "02:30" }, "2026-10-25T00:30:00Z")).toBe("2026-10-26T01:30:00.000Z");
  });

  it("runs weekly on the local weekday, across months, years and DST", () => {
    const monday = { every: "week", weekday: 1, at: "03:00" } as const;
    // 1 June 2026 is a Monday; 03:00 in Rome is 01:00 UTC in summer.
    expect(next(monday, "2026-06-01T00:59:00Z")).toBe("2026-06-01T01:00:00.000Z");
    expect(next(monday, "2026-06-01T01:00:00Z")).toBe("2026-06-08T01:00:00.000Z");
    expect(next(monday, "2026-12-29T12:00:00Z")).toBe("2027-01-04T02:00:00.000Z");
    // Sunday 29 March 2026, when 02:30 does not exist.
    expect(next({ every: "week", weekday: 7, at: "02:30" }, "2026-03-23T00:00:00Z")).toBe("2026-03-29T01:30:00.000Z");
  });

  it("runs monthly on the day, or on the last day of a shorter month", () => {
    expect(next({ every: "month", day: 1, at: "07:00" }, "2026-01-15T00:00:00Z")).toBe("2026-02-01T06:00:00.000Z");
    expect(next({ every: "month", day: 31, at: "07:00" }, "2026-02-01T00:00:00Z")).toBe("2026-02-28T06:00:00.000Z");
    expect(next({ every: "month", day: 31, at: "07:00" }, "2026-02-28T06:00:00Z")).toBe("2026-03-31T05:00:00.000Z");
    expect(next({ every: "month", day: 15, at: "00:00" }, "2026-12-15T00:00:00Z")).toBe("2027-01-14T23:00:00.000Z");
  });

  it("agrees with Temporal over a year of instants and every cadence kind", () => {
    const cadences: Cadence[] = [
      { every: "hour", minute: 0 },
      { every: "hour", minute: 45 },
      { every: "day", at: "02:30" },
      { every: "day", at: "23:15" },
      { every: "week", weekday: 1, at: "03:00" },
      { every: "week", weekday: 7, at: "02:30" },
      { every: "month", day: 31, at: "02:30" },
      { every: "month", day: 29, at: "00:00" },
    ];
    const expected = (cadence: Cadence, after: Date, zone: string): string => {
      let zdt = Temporal.Instant.fromEpochMilliseconds(after.getTime()).toZonedDateTimeISO(zone);
      if (cadence.every === "hour") {
        let t = zdt.round({ smallestUnit: "minute", roundingMode: "floor" }).add({ minutes: 1 });
        while (t.minute !== cadence.minute) t = t.add({ minutes: 1 });
        return new Date(t.epochMilliseconds).toISOString();
      }
      const [hour, minute] = cadence.at.split(":").map(Number) as [number, number];
      for (let i = 0; i < 400; i++) {
        const date = zdt.toPlainDate();
        const day = cadence.every === "month" ? Math.min(cadence.day, date.daysInMonth) : date.day;
        if (date.day !== day || (cadence.every === "week" && date.dayOfWeek !== cadence.weekday)) {
          zdt = zdt.add({ days: 1 });
          continue;
        }
        const run = Temporal.PlainDateTime.from({
          year: date.year,
          month: date.month,
          day,
          hour,
          minute,
        }).toZonedDateTime(zone, { disambiguation: "compatible" });
        if (run.epochMilliseconds > after.getTime()) return new Date(run.epochMilliseconds).toISOString();
        zdt = zdt.add({ days: 1 });
      }
      throw new Error("no run within 400 days");
    };
    for (const zone of [ROME, "America/New_York", "Australia/Lord_Howe", "UTC"])
      for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 7 * 3_600_000 + 13 * 60_000)
        for (const cadence of cadences)
          expect(nextRun(cadence, new Date(t), zone).toISOString(), `${zone} ${JSON.stringify(cadence)}`).toBe(
            expected(cadence, new Date(t), zone),
          );
  });
});

describe("zonedInstant", () => {
  it("turns a wall-clock time into an instant, as Temporal's compatible disambiguation does", () => {
    expect(zonedInstant({ year: 2026, month: 7, day: 1, hour: 12, minute: 0 }, ROME).toISOString()).toBe(
      "2026-07-01T10:00:00.000Z",
    );
    expect(zonedInstant({ year: 2026, month: 3, day: 29, hour: 2, minute: 0 }, ROME).toISOString()).toBe(
      "2026-03-29T01:00:00.000Z",
    );
  });
});
