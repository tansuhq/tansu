import { describe, expect, it } from "vitest";
import { spanClass } from "../src/blocks/grid.ts";

describe("spanClass", () => {
  it("is full width by default", () => {
    expect(spanClass()).toBe("col-span-12");
    expect(spanClass({})).toBe("col-span-12");
  });

  it("gives a class per breakpoint", () => {
    expect(spanClass({ sm: 12, md: 6, lg: 3 })).toBe("col-span-12 md:col-span-6 lg:col-span-3");
    expect(spanClass({ md: 4 })).toBe("col-span-12 md:col-span-4");
    expect(spanClass({ sm: 1 })).toBe("col-span-1");
  });
});
