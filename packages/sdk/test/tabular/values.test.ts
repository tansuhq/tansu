import { describe, expect, it } from "vitest";
import { isBlank, notationOf, readDate, readMoney, readMonth, readNumber, readRate } from "../../src/tabular/index.ts";

const comma = { decimal: ",", dates: "dmy" } as const;
const point = { decimal: ".", dates: "mdy" } as const;

describe("readNumber", () => {
  it.each([
    ["1.234,56", 1234.56],
    ["1 234,56", 1234.56],
    ["1\u202f234\u202f567,5", 1234567.5],
    ["1'234,5", 1234.5],
    ["1234", 1234],
    [",5", 0.5],
    ["5,", 5],
    ["-3", -3],
    ["−3", -3],
    ["3-", -3],
    ["(12,50)", -12.5],
    ["€ -3", -3],
    ["-€ 3", -3],
    ["12,50 EUR", 12.5],
    ["$12", 12],
    ["+7", 7],
    ["-", 0],
    ["€ -", 0],
    ["-0", 0],
    [4.25, 4.25],
  ])("reads %j with a decimal comma as %d", (cell, value) => expect(readNumber(cell, comma)).toBe(value));

  it("reads the other notation", () => {
    expect(readNumber("1,234.56", point)).toBe(1234.56);
    expect(readNumber("(1,000)", point)).toBe(-1000);
  });

  it.each(["1234.56", "1.23,4", "1.234.56", "1.234 567,0", "--3", "-3-", "(-3)", "1e3", "abc", "€", "()", ",", "3 kg"])(
    "refuses %j",
    (cell) => expect(readNumber(cell, comma)).toBeUndefined(),
  );
  it("refuses a boolean and an endless number", () => {
    expect(readNumber(true, comma)).toBeUndefined();
    expect(readNumber(Number.NaN, comma)).toBeUndefined();
  });
  it.each([null, undefined, "", "  "])("%j is no value", (cell) => {
    expect(isBlank(cell)).toBe(true);
    expect(readNumber(cell, comma)).toBeNull();
    expect(readMoney(cell, comma, 2)).toBeNull();
    expect(readDate(cell, comma)).toBeNull();
    expect(readMonth(cell, comma)).toBeNull();
    expect(readRate(cell, comma)).toBeNull();
  });
});

describe("readMoney", () => {
  it.each([
    ["1.234,56", 2, 123456],
    ["-0,07", 2, -7],
    ["1,1", 2, 110],
    ["12,3456", 2, 1235],
    ["0,125", 2, 13],
    ["0,995", 2, 100],
    ["90071992547409,91", 2, 9007199254740991],
    ["1234", 0, 1234],
    ["1,5", 0, 2],
    ["1,234", 3, 1234],
    ["-0,001", 2, 0],
    [1.005, 2, 101],
    [-12.3, 2, -1230],
  ])("reads %j with %d decimals as %d minor units", (cell, exponent, minor) =>
    expect(readMoney(cell, comma, exponent)).toBe(minor),
  );

  it("refuses what may be thousands in the other notation", () => {
    expect(readMoney("1,234", comma, 2)).toBeUndefined();
    expect(readMoney("12.500", point, 2)).toBeUndefined();
  });
  it("refuses more than a safe integer, and what is no amount", () => {
    expect(readMoney("99999999999999999", comma, 2)).toBeUndefined();
    expect(readMoney(1e300, comma, 2)).toBeUndefined();
    expect(readMoney("n/a", comma, 2)).toBeUndefined();
    expect(readMoney(false, comma, 2)).toBeUndefined();
  });
});

describe("readRate", () => {
  it("reads a percentage, or a rate as a sheet stores it", () => {
    expect(readRate("12,5%", comma)).toBe(0.125);
    expect(readRate("-3 %", comma)).toBe(-0.03);
    expect(readRate("0,125", comma)).toBe(0.125);
    expect(readRate(0.125, comma)).toBe(0.125);
    expect(readRate("%", comma)).toBeUndefined();
  });
});

describe("readDate", () => {
  it.each([
    ["2030-02-01", "2030-02-01"],
    ["2030/2/1", "2030-02-01"],
    ["01/02/2030", "2030-02-01"],
    ["1.2.30", "2030-02-01"],
    ["1-2-99", "1999-02-01"],
    ["1 feb 2030", "2030-02-01"],
    ["1 Febbraio 2030", "2030-02-01"],
    ["01-Feb-30", "2030-02-01"],
    ["Feb 1, 2030", "2030-02-01"],
    ["2030 Sept 1", "2030-09-01"],
    ["2030-02-01T10:20:30Z", "2030-02-01"],
    ["01/02/2030 10:20", "2030-02-01"],
    ["01/02/2030, 10:20 PM", "2030-02-01"],
    ["1  Feb\t2030   10.20.30,5 +01:00", "2030-02-01"],
    // The days and the time of a sheet's own dates.
    [47515, "2030-02-01"],
    [47515.75, "2030-02-01"],
  ])("reads %j as the day %s", (cell, date) => expect(readDate(cell, comma)).toEqual({ date, precision: "day" }));

  it.each(["2030-02", "2/2030", "feb 2030", "Febbraio 2030", "feb-30", "2030 February", "02.2030"])(
    "reads %j as a month",
    (cell) => {
      expect(readDate(cell, comma)).toEqual({ date: "2030-02-01", precision: "month" });
      expect(readMonth(cell, comma)).toBe("2030-02");
    },
  );

  it("takes the order it is given when only that settles it", () => {
    expect(readDate("01/02/2030", point)?.date).toBe("2030-01-02");
    expect(readDate("2030-01-02", point)?.date).toBe("2030-01-02");
    expect(readDate("13/02/2030", point)).toBeUndefined();
  });

  it.each([
    "31/02/2030",
    "2030-13",
    "2030-02-30",
    "02/30",
    "ma 2030",
    "foo 2030",
    "1 foo 2030",
    "1 2 3 2030",
    "123/02/2030",
    "01/02/203",
    "2030-foo-1",
    "soon",
    `1 feb 2030${" ".repeat(60)}`,
    2030,
    202001,
    true,
  ])("refuses %j", (cell) => {
    expect(readDate(cell, comma)).toBeUndefined();
    expect(readMonth(cell, comma)).toBeUndefined();
  });
});

it("notationOf reads a locale", () => {
  expect(notationOf("it-IT")).toEqual({ decimal: ",", dates: "dmy" });
  expect(notationOf("en-US")).toEqual({ decimal: ".", dates: "mdy" });
  expect(notationOf("en-GB")).toEqual({ decimal: ".", dates: "dmy" });
  expect(notationOf("sv-SE")).toEqual({ decimal: ",", dates: "dmy" });
});
