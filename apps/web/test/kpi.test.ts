import { describe, expect, it } from "vitest";
import { kpiDelta } from "../src/blocks/kpi.ts";

const options = { numberLocale: "en-US", currency: "EUR", currencyExponent: 2, language: "en" };

describe("kpiDelta", () => {
  it("colours a rise good when up is good, and bad when down is good", () => {
    expect(kpiDelta({ format: "money", good: "up" }, { value: 15000, previous: 10000 }, options)).toEqual({
      text: "+€50.00",
      role: "good",
    });
    expect(kpiDelta({ format: "money", good: "down" }, { value: 15000, previous: 10000 }, options)?.role).toBe("bad");
  });

  it("colours a fall good when down is good", () => {
    const delta = kpiDelta({ format: "number", good: "down" }, { value: 3, previous: 5 }, options);
    expect(delta).toEqual({ text: "-2", role: "good" });
    expect(kpiDelta({ format: "number", good: "up" }, { value: 3, previous: 5 }, options)?.role).toBe("bad");
  });

  it("is neutral with no change or no direction, and absent without a previous value", () => {
    expect(kpiDelta({ format: "number", good: "up" }, { value: 5, previous: 5 }, options)?.role).toBe("neutral");
    expect(kpiDelta({ format: "number" }, { value: 6, previous: 5 }, options)).toEqual({ text: "+1", role: "neutral" });
    expect(kpiDelta({ format: "number", good: "up" }, { value: 5 }, options)).toBeNull();
    expect(kpiDelta({ format: "number", good: "up" }, { value: 5, previous: null }, options)).toBeNull();
    expect(kpiDelta({ format: "number", good: "up" }, { value: null, previous: 5 }, options)).toBeNull();
  });
});
