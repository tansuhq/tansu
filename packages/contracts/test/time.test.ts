import { describe, expect, it } from "vitest";
import {
  addMonths,
  IsoDateSchema,
  MonthRangeSchema,
  MonthSchema,
  monthsBetween,
  monthsInRange,
  PrecisionSchema,
  RateSchema,
} from "../src/time.ts";

describe("MonthSchema", () => {
  it("accepts YYYY-MM with a month from 01 to 12", () => {
    for (const month of ["2026-01", "2026-12", "1999-07", "0001-01", "9999-12"]) {
      expect(MonthSchema.parse(month)).toBe(month);
    }
  });

  it("rejects malformed months", () => {
    for (const month of [
      "2026-13",
      "2026-00",
      "2026-1",
      "26-01",
      "2026/01",
      "2026-01-01",
      " 2026-01",
      "0000-01",
      "",
      202601,
    ]) {
      expect(MonthSchema.safeParse(month).success, String(month)).toBe(false);
    }
  });
});

describe("IsoDateSchema", () => {
  it("accepts real calendar dates", () => {
    for (const date of ["2026-01-31", "2026-12-01", "2024-02-29", "2000-02-29", "2026-04-30"]) {
      expect(IsoDateSchema.parse(date)).toBe(date);
    }
  });

  it("rejects dates that do not exist, leap days included", () => {
    for (const date of [
      "2026-02-29",
      "1900-02-29",
      "2026-04-31",
      "2026-02-30",
      "2026-13-01",
      "2026-01-00",
      "2026-01-32",
    ]) {
      expect(IsoDateSchema.safeParse(date).success, date).toBe(false);
    }
  });

  it("rejects other shapes", () => {
    for (const date of ["2026-1-01", "2026-01-1", "2026-01", "2026-01-01T00:00:00Z", "", 20260101]) {
      expect(IsoDateSchema.safeParse(date).success, String(date)).toBe(false);
    }
  });
});

describe("PrecisionSchema and RateSchema", () => {
  it("accept day or month precision only", () => {
    expect(PrecisionSchema.parse("day")).toBe("day");
    expect(PrecisionSchema.parse("month")).toBe("month");
    expect(PrecisionSchema.safeParse("year").success).toBe(false);
  });

  it("accept finite rates of either sign and refuse the rest", () => {
    expect(RateSchema.parse(0.26)).toBe(0.26);
    expect(RateSchema.parse(-0.05)).toBe(-0.05);
    for (const rate of [Number.NaN, Number.POSITIVE_INFINITY, "0.26"]) {
      expect(RateSchema.safeParse(rate).success, String(rate)).toBe(false);
    }
  });
});

describe("month arithmetic", () => {
  it("adds months across year boundaries in both directions", () => {
    expect(addMonths("2026-01", 0)).toBe("2026-01");
    expect(addMonths("2026-11", 1)).toBe("2026-12");
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-03", 25)).toBe("2028-04");
    expect(addMonths("2026-03", -27)).toBe("2023-12");
  });

  it("refuses a non-integer count, a malformed month and a result outside 0001-9999", () => {
    expect(() => addMonths("2026-01", 1.5)).toThrow(RangeError);
    expect(() => addMonths("2026-13", 1)).toThrow(RangeError);
    expect(() => addMonths("9999-12", 1)).toThrow(RangeError);
    expect(() => addMonths("0001-01", -1)).toThrow(RangeError);
  });

  it("counts the months from one month to another, signed", () => {
    expect(monthsBetween("2026-01", "2026-01")).toBe(0);
    expect(monthsBetween("2025-12", "2026-01")).toBe(1);
    expect(monthsBetween("2026-01", "2025-12")).toBe(-1);
    expect(monthsBetween("2020-02", "2026-05")).toBe(75);
    expect(() => monthsBetween("2026-1", "2026-02")).toThrow(RangeError);
  });

  it("iterates an inclusive range in ascending order", () => {
    expect([...monthsInRange({ from: "2025-11", to: "2026-02" })]).toEqual([
      "2025-11",
      "2025-12",
      "2026-01",
      "2026-02",
    ]);
    expect([...monthsInRange({ from: "2026-05", to: "2026-05" })]).toEqual(["2026-05"]);
  });

  it("refuses to iterate a range that is not valid", () => {
    expect(() => [...monthsInRange({ from: "2026-02", to: "2026-01" })]).toThrow(RangeError);
  });
});

describe("MonthRangeSchema", () => {
  it("accepts from <= to, up to 600 months inclusive", () => {
    expect(MonthRangeSchema.parse({ from: "2026-01", to: "2026-01" })).toEqual({ from: "2026-01", to: "2026-01" });
    expect(MonthRangeSchema.safeParse({ from: "2000-01", to: "2049-12" }).success).toBe(true);
  });

  it("rejects from > to, more than 600 months and malformed ends", () => {
    expect(MonthRangeSchema.safeParse({ from: "2026-02", to: "2026-01" }).success).toBe(false);
    expect(MonthRangeSchema.safeParse({ from: "2000-01", to: "2050-01" }).success).toBe(false);
    expect(MonthRangeSchema.safeParse({ from: "2026-1", to: "2026-02" }).success).toBe(false);
    expect(MonthRangeSchema.safeParse({ from: "2026-01" }).success).toBe(false);
  });
});
