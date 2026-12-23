import { describe, expect, it } from "vitest";
import { decodeText, parseCsv } from "../../src/tabular/index.ts";

const rows = (text: string) => parseCsv(text).rows;

describe("parseCsv", () => {
  it("reads quoted cells with delimiters, line breaks and doubled quotes", () => {
    expect(rows('a,b\r\n"x, ""y""","two\nlines"\r\n')).toEqual([
      ["a", "b"],
      ['x, "y"', "two\nlines"],
    ]);
  });

  it("keeps empty cells, also at the end, and takes any line end", () => {
    expect(rows("a,b,\n,,\r1,2,3")).toEqual([
      ["a", "b", ""],
      ["", "", ""],
      ["1", "2", "3"],
    ]);
    expect(rows("a,b,")).toEqual([["a", "b", ""]]);
    expect(rows("")).toEqual([]);
  });

  it("keeps a blank line as a row, so that rows keep their numbers", () => {
    expect(rows("a,b\n\n1,2")).toEqual([["a", "b"], [""], ["1", "2"]]);
  });

  it("drops a byte order mark", () => expect(rows("\ufeffa,b")).toEqual([["a", "b"]]));

  it("takes a quote inside a cell as a character, and one never closed to the end", () => {
    expect(rows('5" pipe,1')).toEqual([['5" pipe', "1"]]);
    expect(rows('a,"b,c')).toEqual([["a", "b,c"]]);
  });

  it.each([
    ["Date;Amount;Note\n01/02/2030;12,50;a, b\n02/02/2030;3,00;c", ";"],
    ["Date,Amount\n2030-01-02,12.50", ","],
    ["Date\tAmount\n2030-01-02\t12,50", "\t"],
    ["Date|Amount\n2030-01-02|12,50", "|"],
    // A bank's title lines above the table do not decide.
    ["Statement\nAccount 1, main\n\nDate;Amount;Note\n1;2;3\n4;5;6", ";"],
    ["one column\nonly", ","],
  ])("finds the delimiter of %j", (text, delimiter) => expect(parseCsv(text).delimiter).toBe(delimiter));

  it("takes the delimiter it is given", () => expect(parseCsv("a;b,c", ",").rows).toEqual([["a;b", "c"]]));
});

it("decodeText reads UTF-8, else Windows-1252", () => {
  expect(decodeText(new TextEncoder().encode("caffè €"))).toBe("caffè €");
  expect(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0x66, 0xe8, 0x20, 0x80]))).toBe("caffè €");
});
