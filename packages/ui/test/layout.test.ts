import { describe, expect, it } from "vitest";
import { HomeLayoutSchema, MAX_HOME_WIDGETS, MAX_NAV_KEYS, NavPrefsSchema } from "../src/spec.ts";

const item = (widget: string, w = 6, h = 1) => ({ plugin: "greeting-consumer", widget, w, h });

describe("HomeLayoutSchema", () => {
  it("accepts widgets in order with their sizes", () => {
    const layout = { version: 1, items: [item("served", 4, 1), item("greetings", 12, 3)] };
    expect(HomeLayoutSchema.parse(layout)).toEqual(layout);
    expect(HomeLayoutSchema.safeParse({ version: 1, items: [] }).success).toBe(true);
  });

  it("refuses a widget twice, naming it", () => {
    const result = HomeLayoutSchema.safeParse({ version: 1, items: [item("served"), item("served")] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("greeting-consumer/served is on Home twice");
    expect(result.error?.issues[0]?.path).toEqual(["items", 1]);
  });

  it.each([
    ["a width of 0", { version: 1, items: [item("served", 0)] }],
    ["a width over 12", { version: 1, items: [item("served", 13)] }],
    ["a height over 6", { version: 1, items: [item("served", 6, 7)] }],
    ["a fractional size", { version: 1, items: [item("served", 2.5)] }],
    ["a plugin id that is not kebab-case", { version: 1, items: [{ ...item("served"), plugin: "Greeting" }] }],
    ["a widget id with a slash", { version: 1, items: [item("a/b")] }],
    ["an unknown field", { version: 1, items: [{ ...item("served"), x: 0 }] }],
    ["another version", { version: 2, items: [] }],
    ["too many widgets", { version: 1, items: Array.from({ length: MAX_HOME_WIDGETS + 1 }, (_, i) => item(`w${i}`)) }],
  ])("refuses %s", (_, layout) => {
    expect(HomeLayoutSchema.safeParse(layout).success).toBe(false);
  });
});

describe("NavPrefsSchema", () => {
  it("accepts an order and hidden keys, each listed once", () => {
    const prefs = { version: 1, order: ["notes/notes", "group:budget:nav", "budget/month"], hidden: ["notes/notes"] };
    expect(NavPrefsSchema.parse(prefs)).toEqual(prefs);
  });

  it.each([
    ["a key twice in the order", { version: 1, order: ["a/b", "a/b"], hidden: [] }, "a/b is listed twice"],
    ["a key twice in hidden", { version: 1, order: [], hidden: ["a/b", "a/b"] }, "a/b is listed twice"],
    ["an empty key", { version: 1, order: [""], hidden: [] }, undefined],
    [
      "too many keys",
      { version: 1, order: Array.from({ length: MAX_NAV_KEYS + 1 }, (_, i) => `p/${i}`), hidden: [] },
      undefined,
    ],
    ["an unknown field", { version: 1, order: [], hidden: [], extra: 1 }, undefined],
  ])("refuses %s", (_, prefs, message) => {
    const result = NavPrefsSchema.safeParse(prefs);
    expect(result.success).toBe(false);
    if (message) expect(result.error?.issues[0]?.message).toBe(message);
  });
});
