import type { ConfigSchema } from "@tansuhq/sdk";
import { describe, expect, it } from "vitest";
import { validateConfig } from "../src/settings/config.ts";

const schema: ConfigSchema = {
  type: "object",
  additionalProperties: false,
  required: ["target"],
  properties: {
    target: { type: "integer", minimum: 0 },
    rate: { type: "number", maximum: 1 },
    note: { type: "string", minLength: 2, maxLength: 5 },
    mode: { type: "string", enum: ["fast", "slow"] },
    start: { type: "string", format: "month", pattern: "^20" },
    on: { type: "boolean" },
    tags: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 2 },
    link: { type: "object", required: ["url"], properties: { url: { type: "string", format: "uri" } } },
  },
};

describe("validateConfig", () => {
  it("accepts a valid configuration", () => {
    expect(
      validateConfig(schema, {
        target: 10,
        rate: 0.5,
        note: "ok",
        mode: "fast",
        start: "2026-01",
        on: true,
        tags: ["a"],
        link: { url: "https://example.com" },
      }),
    ).toEqual({});
  });

  it("gives one i18n key per field that fails", () => {
    expect(
      validateConfig(schema, {
        rate: 2,
        note: "toolong",
        mode: "medium",
        start: "2026-13",
        on: "yes",
        tags: [],
        link: {},
        extra: 1,
      }),
    ).toEqual({
      target: "validation.required",
      rate: "validation.tooLarge",
      note: "validation.tooLong",
      mode: "validation.choice",
      start: "validation.format",
      on: "validation.type",
      tags: "validation.tooFew",
      "link.url": "validation.required",
      extra: "validation.unknown",
    });
  });

  it("names array items and the remaining bounds", () => {
    expect(validateConfig(schema, { target: -1, note: "x", tags: ["a", 2, "c"] })).toEqual({
      target: "validation.tooSmall",
      note: "validation.tooShort",
      "tags.1": "validation.type",
      tags: "validation.tooMany",
    });
    expect(validateConfig(schema, { target: 1, start: "1999-01" })).toEqual({ start: "validation.pattern" });
  });

  it("checks the dialect's month format, wherever it sits", () => {
    const months: ConfigSchema = {
      type: "object",
      properties: {
        list: { type: "array", items: { type: "string", format: "month" } },
        span: { type: "object", properties: { from: { type: "string", format: "month" } } },
      },
    };
    expect(validateConfig(months, { list: ["2026-01", "2026-1"], span: { from: "26-01" } })).toEqual({
      "list.1": "validation.format",
      "span.from": "validation.format",
    });
    expect(validateConfig(months, { list: ["2026-12"], span: {} })).toEqual({});
  });

  it("refuses anything but an object", () => {
    expect(validateConfig(schema, [])).toEqual({ "": "validation.type" });
    expect(validateConfig(schema, null)).toEqual({ "": "validation.type" });
  });
});
