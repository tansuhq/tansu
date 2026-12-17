import type { ConfigFieldSchema, ConfigSchema } from "@tansuhq/sdk";

// The settings form, generated from a plugin's config.schema.json
// (docs/plugin-api.md, Configuration; ADR 0009). Form values are strings and
// booleans keyed by field path; these functions convert between them and the
// stored configuration: money in major units on screen and minor units
// stored, percent as 12.5 on screen and 0.125 stored, a list one item per line.

export type Input =
  | "text"
  | "textarea"
  | "password"
  | "select"
  | "number"
  | "money"
  | "percent"
  | "month"
  | "date"
  | "url"
  | "toggle"
  | "list";

export type Field =
  | {
      kind: "input";
      path: string;
      input: Input;
      label: string;
      help?: string;
      required: boolean;
      options?: (string | number)[];
      min?: number;
      max?: number;
      /** A write-only field: whether a value is stored. The form never holds it. */
      secret?: { set: boolean };
    }
  | { kind: "group"; path: string; label: string; help?: string; fields: Field[] };

export type FormValues = Record<string, string | boolean>;

/** The form value that asks to remove a stored secret. */
export const clearKey = (path: string) => `${path}:clear`;

/** A checkbox's change as the form's `onChange(path, checked)`; pure, so it is tested without a DOM. */
export const checkedChange =
  (onChange: (path: string, value: boolean) => void, path: string) => (event: { target: { checked: boolean } }) =>
    onChange(path, event.target.checked);

/** `t` translates a key; fields fall back to the schema's title and description, then the name. */
type Translate = (key: string) => string;

function inputOf(schema: ConfigFieldSchema): Input {
  if (schema["x-tansu-secret"] === true) return "password";
  const widget = schema["x-tansu-widget"];
  if (
    widget === "money" ||
    widget === "percent" ||
    widget === "textarea" ||
    widget === "password" ||
    widget === "month"
  )
    return widget;
  if (widget === "select" || schema.enum) return "select";
  if (schema.type === "boolean") return "toggle";
  if (schema.type === "array") return "list";
  if (schema.type === "integer" || schema.type === "number") return "number";
  if (schema.format === "month") return "month";
  if (schema.format === "date") return "date";
  if (schema.format === "uri") return "url";
  return "text";
}

const ordered = (properties: Record<string, ConfigFieldSchema>) =>
  Object.entries(properties)
    .map(([name, field], index) => ({ name, field, index }))
    .sort(
      (a, b) => (a.field["x-tansu-order"] ?? Infinity) - (b.field["x-tansu-order"] ?? Infinity) || a.index - b.index,
    );

/** The form's fields: those with `x-tansu-order` first, by it, then the rest in schema order; an object field becomes a group. */
export function fieldsOf(
  schema: ConfigSchema,
  t: Translate,
  prefix = "",
  secrets: Readonly<Record<string, boolean>> = {},
): Field[] {
  const required = new Set(schema.required ?? []);
  return ordered(schema.properties).map(({ name, field }) => {
    const path = prefix ? `${prefix}.${name}` : name;
    const label = field["x-tansu-label"] ? t(field["x-tansu-label"]) : (field.title ?? name);
    const helpText = field["x-tansu-help"] ? t(field["x-tansu-help"]) : field.description;
    const help = helpText ? { help: helpText } : {};
    if (field.type === "object")
      return { kind: "group", path, label, ...help, fields: fieldsOf(field as ConfigSchema, t, path) };
    return {
      kind: "input",
      path,
      input: inputOf(field),
      label,
      ...help,
      required: required.has(name),
      ...(field.enum ? { options: field.enum } : {}),
      ...(field.minimum === undefined ? {} : { min: field.minimum }),
      ...(field.maximum === undefined ? {} : { max: field.maximum }),
      ...(field["x-tansu-secret"] === true ? { secret: { set: secrets[name] === true } } : {}),
    };
  });
}

const fromStored = (field: ConfigFieldSchema, value: unknown, exponent: number): string => {
  if (value === undefined || value === null) return "";
  const widget = field["x-tansu-widget"];
  if (widget === "money" && typeof value === "number") return String(value / 10 ** exponent);
  if (widget === "percent" && typeof value === "number") return String(Number((value * 100).toPrecision(12)));
  return String(value);
};

/** The stored configuration as form values. */
export function toForm(
  schema: ConfigSchema,
  config: Record<string, unknown>,
  exponent: number,
  prefix = "",
): FormValues {
  const values: FormValues = {};
  for (const [name, field] of Object.entries(schema.properties)) {
    const path = prefix ? `${prefix}.${name}` : name;
    const value = config[name];
    if (field.type === "object") {
      const nested = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
      Object.assign(values, toForm(field as ConfigSchema, nested, exponent, path));
    } else if (field.type === "boolean") values[path] = value === true;
    else if (field.type === "array") values[path] = Array.isArray(value) ? value.map(String).join("\n") : "";
    else if (field["x-tansu-secret"] === true) values[path] = "";
    else values[path] = fromStored(field, value, exponent);
  }
  return values;
}

type Parsed = { ok: true; value: unknown } | { ok: false };

function parseScalar(field: ConfigFieldSchema, text: string, exponent: number): Parsed {
  if (field.type === "string") return { ok: true, value: text };
  const number = Number(text.trim().replace(",", "."));
  if (text.trim() === "" || !Number.isFinite(number)) return { ok: false };
  const widget = field["x-tansu-widget"];
  if (widget === "money") return { ok: true, value: Math.round(number * 10 ** exponent) };
  if (widget === "percent") return { ok: true, value: Number((number / 100).toPrecision(12)) };
  return { ok: true, value: number };
}

/**
 * The form values as a configuration to save, or the fields that do not
 * parse (a number field with text in it). An empty field is left out; the
 * server's validation then reports a required one. An empty secret is left
 * out too, which keeps the stored one.
 */
export function fromForm(
  schema: ConfigSchema,
  values: FormValues,
  exponent: number,
  prefix = "",
): { ok: true; config: Record<string, unknown> } | { ok: false; fields: Record<string, string> } {
  const config: Record<string, unknown> = {};
  const fields: Record<string, string> = {};
  for (const [name, field] of Object.entries(schema.properties)) {
    const path = prefix ? `${prefix}.${name}` : name;
    if (field.type === "object") {
      const nested = fromForm(field as ConfigSchema, values, exponent, path);
      if (nested.ok) {
        if (Object.keys(nested.config).length > 0) config[name] = nested.config;
      } else Object.assign(fields, nested.fields);
      continue;
    }
    const value = values[path];
    if (field.type === "boolean") {
      config[name] = value === true;
      continue;
    }
    const text = typeof value === "string" ? value : "";
    if (field["x-tansu-secret"] === true) {
      // Empty keeps the stored secret; the clear box sends null, which removes it.
      if (values[clearKey(path)] === true) config[name] = null;
      else if (text !== "") config[name] = text;
      continue;
    }
    if (field.type === "array") {
      const lines = text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length === 0) continue;
      const items = lines.map((line) => parseScalar(field.items as ConfigFieldSchema, line, exponent));
      if (items.every((item) => item.ok)) config[name] = items.map((item) => (item as { value: unknown }).value);
      else fields[path] = "validation.type";
      continue;
    }
    if (text.trim() === "") continue;
    const parsed = parseScalar(field, text, exponent);
    if (parsed.ok) config[name] = parsed.value;
    else fields[path] = "validation.type";
  }
  return Object.keys(fields).length > 0 ? { ok: false, fields } : { ok: true, config };
}
