import type { ConfigSchema } from "@tansuhq/sdk";
import { describe, expect, it } from "vitest";
import { checkedChange, clearKey, fieldsOf, fromForm, toForm } from "../src/settings/form.ts";

const schema: ConfigSchema = {
  type: "object",
  required: ["target"],
  properties: {
    note: { type: "string", "x-tansu-widget": "textarea", "x-tansu-order": 9 },
    target: { type: "integer", minimum: 0, "x-tansu-widget": "money", "x-tansu-label": "goals:settings.target" },
    rate: { type: "number", maximum: 1, "x-tansu-widget": "percent", "x-tansu-help": "goals:settings.rateHelp" },
    secret: { type: "string", "x-tansu-widget": "password" },
    mode: { type: "string", enum: ["fast", "slow"], title: "Mode", description: "How fast" },
    level: { type: "integer", enum: [1, 2], "x-tansu-widget": "select" },
    count: { type: "integer" },
    start: { type: "string", format: "month" },
    end: { type: "string", "x-tansu-widget": "month" },
    day: { type: "string", format: "date" },
    site: { type: "string", format: "uri" },
    name: { type: "string" },
    on: { type: "boolean" },
    tags: { type: "array", items: { type: "string" } },
    sizes: { type: "array", items: { type: "number" } },
    link: { type: "object", properties: { label: { type: "string" }, weight: { type: "number" } } },
  },
};

const t = (key: string) => `t(${key})`;

describe("fieldsOf", () => {
  it("gives each type and widget its input, ordered fields first, then schema order", () => {
    const fields = fieldsOf(schema, t);
    expect(fields.map((f) => (f.kind === "input" ? `${f.path}:${f.input}` : `${f.path}:group`))).toEqual([
      "note:textarea",
      "target:money",
      "rate:percent",
      "secret:password",
      "mode:select",
      "level:select",
      "count:number",
      "start:month",
      "end:month",
      "day:date",
      "site:url",
      "name:text",
      "on:toggle",
      "tags:list",
      "sizes:list",
      "link:group",
    ]);
    const two: ConfigSchema = {
      type: "object",
      properties: {
        b: { type: "string", "x-tansu-order": 2 },
        c: { type: "string" },
        a: { type: "string", "x-tansu-order": 1 },
      },
    };
    expect(fieldsOf(two, t).map((f) => f.path)).toEqual(["a", "b", "c"]);
  });

  it("translates hint keys and falls back to title, description and name", () => {
    const [, target, rate, , mode] = fieldsOf(schema, t);
    expect(target).toMatchObject({ label: "t(goals:settings.target)", required: true, min: 0 });
    expect(rate).toMatchObject({ label: "rate", help: "t(goals:settings.rateHelp)", required: false, max: 1 });
    expect(mode).toMatchObject({ label: "Mode", help: "How fast", options: ["fast", "slow"] });
    const link = fieldsOf(schema, t).find((f) => f.path === "link");
    expect(link?.kind === "group" && link.fields.map((f) => f.path)).toEqual(["link.label", "link.weight"]);
  });
});

describe("toForm and fromForm", () => {
  const config = {
    target: 123456,
    rate: 0.125,
    mode: "slow",
    level: 2,
    count: 3,
    on: true,
    tags: ["a", "b"],
    sizes: [1.5],
    link: { label: "x", weight: 2 },
  };

  it("show money in major units, percent times 100, lists one per line", () => {
    const form = toForm(schema, config, 2);
    expect(form).toMatchObject({
      target: "1234.56",
      rate: "12.5",
      mode: "slow",
      level: "2",
      count: "3",
      on: true,
      tags: "a\nb",
      sizes: "1.5",
      "link.label": "x",
      "link.weight": "2",
      name: "",
    });
    expect(toForm(schema, {}, 2)).toMatchObject({ on: false, tags: "", "link.label": "" });
  });

  it("round-trip a configuration", () => {
    expect(fromForm(schema, toForm(schema, config, 2), 2)).toEqual({ ok: true, config: { ...config } });
    expect(fromForm(schema, toForm(schema, { target: 5 }, 0), 0)).toEqual({
      ok: true,
      config: { target: 5, on: false },
    });
  });

  it("accept a decimal comma and leave empty fields out", () => {
    expect(fromForm(schema, { target: "12,5", rate: "", name: " " }, 2)).toEqual({
      ok: true,
      config: { target: 1250, on: false },
    });
  });

  it("report fields that do not parse as numbers", () => {
    expect(fromForm(schema, { target: "a lot", sizes: "1\nmany", "link.weight": "heavy" }, 2)).toEqual({
      ok: false,
      fields: { target: "validation.type", sizes: "validation.type", "link.weight": "validation.type" },
    });
  });
});

describe("secret fields", () => {
  const secretSchema: ConfigSchema = {
    type: "object",
    required: ["apiKey"],
    properties: { apiKey: { type: "string", "x-tansu-secret": true }, name: { type: "string" } },
  };

  it("are password inputs that say whether a value is stored", () => {
    expect(fieldsOf(secretSchema, t, "", { apiKey: true })[0]).toMatchObject({
      path: "apiKey",
      input: "password",
      secret: { set: true },
    });
    expect(fieldsOf(secretSchema, t)[0]).toMatchObject({ secret: { set: false } });
    expect(fieldsOf(secretSchema, t)[1]).not.toHaveProperty("secret");
  });

  it("start empty, keep the stored value when left empty, and send null to clear it", () => {
    expect(toForm(secretSchema, { apiKey: "never sent to the browser", name: "x" }, 2)).toEqual({
      apiKey: "",
      name: "x",
    });
    expect(fromForm(secretSchema, { apiKey: "", name: "x" }, 2)).toEqual({ ok: true, config: { name: "x" } });
    expect(fromForm(secretSchema, { apiKey: " new key ", name: "" }, 2)).toEqual({
      ok: true,
      config: { apiKey: " new key " },
    });
    expect(fromForm(secretSchema, { apiKey: "typed", "apiKey:clear": true }, 2)).toEqual({
      ok: true,
      config: { apiKey: null },
    });
  });
});
