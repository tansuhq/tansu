import { describe, expect, it } from "vitest";
import { type ConfigSchema, checkConfigSchema, secretFields, visibleConfigSchema } from "../src/config-schema.ts";

const schema: ConfigSchema = {
  type: "object",
  additionalProperties: false,
  required: ["target"],
  properties: {
    target: { type: "integer", minimum: 0, "x-tansu-widget": "money", "x-tansu-label": "goals:settings.target" },
    rate: { type: "number", "x-tansu-widget": "percent", "x-tansu-role": "editor" },
    note: { type: "string", maxLength: 200, "x-tansu-widget": "textarea", "x-tansu-order": 3 },
    start: { type: "string", format: "month" },
    mode: { type: "string", enum: ["fast", "slow"], "x-tansu-widget": "select", "x-tansu-role": "viewer" },
    on: { type: "boolean", default: true },
    tags: { type: "array", items: { type: "string", pattern: "^[a-z]+$" }, maxItems: 5 },
    link: { type: "object", properties: { url: { type: "string", format: "uri" }, label: { type: "string" } } },
  },
};

const problems = (s: unknown) => checkConfigSchema(s).map((p) => `${p.path}: ${p.message}`);

describe("checkConfigSchema", () => {
  it("accepts every type, format and widget of the dialect", () => {
    expect(checkConfigSchema(schema)).toEqual([]);
    expect(checkConfigSchema({ $schema: "https://json-schema.org/draft/2020-12/schema", ...schema })).toEqual([]);
  });

  it("wants an object at the root", () => {
    expect(problems({ type: "string" })).toEqual(['(root): the root is "type": "object"']);
    expect(problems([])).toEqual(['(root): the root is "type": "object"']);
    expect(problems({ type: "object" })).toEqual(["(root): an object lists its properties"]);
  });

  it("rejects keywords outside the dialect", () => {
    const field = (f: object) => problems({ type: "object", properties: { f } });
    expect(field({ type: "string", oneOf: [] })).toEqual(["f: oneOf is not supported for a string field"]);
    expect(field({ type: "integer", pattern: "x" })).toEqual(["f: pattern is not supported for a integer field"]);
    expect(field({ type: "null" })).toEqual(["f: type is one of string, integer, number, boolean, array, object"]);
    expect(field({ type: "string", $ref: "#/x" })).toEqual(["f: $ref is not supported for a string field"]);
    expect(field("string" as unknown as object)).toEqual(["f: a field schema is an object"]);
    expect(problems({ type: "object", properties: {}, patternProperties: {} })).toEqual([
      "(root): patternProperties is not supported for a object field",
    ]);
  });

  it("takes x-tansu-secret on a top-level string without a default, and nowhere else", () => {
    const schema = {
      type: "object",
      properties: { key: { type: "string", "x-tansu-secret": true }, n: { type: "integer" } },
    };
    expect(problems(schema)).toEqual([]);
    expect(secretFields(schema as ConfigSchema)).toEqual(["key"]);
    const field = (f: object) => problems({ type: "object", properties: { f } });
    expect(field({ type: "string", "x-tansu-secret": false })).toEqual(["f: x-tansu-secret is true or absent"]);
    expect(field({ type: "integer", "x-tansu-secret": true })).toEqual([
      "f: x-tansu-secret marks a top-level string field",
    ]);
    expect(field({ type: "string", "x-tansu-secret": true, default: "hunter22" })).toEqual([
      "f: a secret has no default: the schema is public",
    ]);
    expect(
      problems({
        type: "object",
        properties: { g: { type: "object", properties: { key: { type: "string", "x-tansu-secret": true } } } },
      }),
    ).toEqual(["g.key: x-tansu-secret marks a top-level string field"]);
  });

  it("checks hints, formats, bounds and enums", () => {
    const field = (f: object) => problems({ type: "object", properties: { f } });
    expect(field({ type: "string", "x-tansu-label": "Target" })).toEqual([
      "f: x-tansu-label is an i18n key, <plugin id>:<path>",
    ]);
    expect(field({ type: "string", "x-tansu-order": 1.5 })).toEqual(["f: x-tansu-order is an integer"]);
    expect(field({ type: "string", "x-tansu-widget": "slider" })[0]).toMatch(/^f: x-tansu-widget is one of/);
    expect(field({ type: "string", "x-tansu-widget": "money" })).toEqual([
      "f: x-tansu-widget money does not fit a string",
    ]);
    expect(field({ type: "string", "x-tansu-widget": "select" })).toEqual(["f: x-tansu-widget select needs an enum"]);
    expect(field({ type: "string", "x-tansu-role": "owner" })).toEqual(["f: x-tansu-role is viewer, editor or admin"]);
    expect(field({ type: "string", format: "email" })).toEqual(["f: format is one of date, month, uri"]);
    expect(field({ type: "integer", enum: [1, 2.5] })).toEqual(["f: enum is a non-empty list of integer values"]);
    expect(field({ type: "string", enum: [] })).toEqual(["f: enum is a non-empty list of string values"]);
    expect(field({ type: "number", enum: [1.5], minimum: "0" })).toEqual(["f: minimum is a number"]);
    expect(field({ type: "string", maxLength: -1 })).toEqual(["f: maxLength is a non-negative integer"]);
    expect(field({ type: "string", pattern: "(" })).toEqual(["f: pattern is a valid regular expression"]);
  });

  it("nests one level: arrays and objects of strings, numbers and booleans", () => {
    const field = (f: object) => problems({ type: "object", properties: { f } });
    expect(field({ type: "array" })).toEqual(["f: an array names its items"]);
    expect(field({ type: "array", items: { type: "object", properties: {} } })).toEqual([
      "f[]: an array or an object holds strings, numbers and booleans only",
    ]);
    expect(field({ type: "object", properties: { g: { type: "array", items: { type: "string" } } } })).toEqual([
      "f.g: an array or an object holds strings, numbers and booleans only",
    ]);
    expect(field({ type: "object", properties: { "bad-name": { type: "string" } } })).toEqual([
      "f.bad-name: a property name is a letter followed by letters, digits or _",
    ]);
    expect(field({ type: "object", properties: { a: { type: "string" } }, additionalProperties: true })).toEqual([
      "f: additionalProperties may only be false",
    ]);
    expect(problems({ type: "object", properties: { a: { type: "string" } }, required: ["b"] })).toEqual([
      "(root): required lists names of this object's properties",
    ]);
  });
});

describe("visibleConfigSchema", () => {
  it("keeps the fields a role may see, admin by default", () => {
    expect(Object.keys(visibleConfigSchema(schema, "viewer").properties)).toEqual(["mode"]);
    expect(Object.keys(visibleConfigSchema(schema, "editor").properties)).toEqual(["rate", "mode"]);
    expect(Object.keys(visibleConfigSchema(schema, "admin").properties)).toHaveLength(8);
    expect(visibleConfigSchema(schema, "viewer").required).toEqual([]);
    const { required: _, ...loose } = schema;
    expect(visibleConfigSchema(loose as ConfigSchema, "viewer")).not.toHaveProperty("required");
  });
});
